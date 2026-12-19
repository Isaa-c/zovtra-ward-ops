#!/usr/bin/env python3
"""ARM 2026 Ward Agent.

Nurse request (plain language) -> NVIDIA Nemotron plan -> safety gate -> robot.
Nemotron only PROPOSES. Every step is validated here before anything moves.

It also watches the ward: it keeps a rolling history of the robot's sensor
readings, works out trends IN CODE (so the numbers are exact), and lets
Nemotron put them into plain words for the nurse. It raises alerts itself,
without the AI, when a reading crosses a fixed limit.

Topics
  /arm/agent/request  (std_msgs/String)  nurse text in ("stop" cancels instantly)
  /arm/agent/reply    (std_msgs/String)  JSON: {state, text, plan, step}
  /arm/agent/cancel   (std_msgs/String)  any message cancels the running task
  /arm/agent/collected (std_msgs/String) patient has taken the item: close the tray and go on
Uses
  navigate_to_pose (Nav2 action), /arm/command (TRAY ...), /arm/telemetry
"""
import collections, glob, json, math, os, re, threading, time, urllib.request, urllib.error

import rclpy
from rclpy.node import Node
from rclpy.action import ActionClient
from rclpy.executors import MultiThreadedExecutor
from std_msgs.msg import String
from nav2_msgs.action import NavigateToPose
from action_msgs.msg import GoalStatus

ENV_FILE = '/ws/agent/agent.env'
MAX_STEPS = 8
MAX_WAIT_S = 120
DEFAULT_WAIT_S = 20
NAV_TIMEOUT_S = 180
LLM_TIMEOUT_S = 90
LLM_MAX_TOKENS = 4000
TRAYS = ('MED', 'FOOD')
STOP_WORDS = ('stop', 'cancel', 'abort', 'halt')
COLLECT_WORDS = ('collected', 'taken', 'received', 'itstaken', 'itscollected', 'patienthastakenit')
COLLECT_TIMEOUT_S = 6 * 60     # tray stays open at the bed until collected, at most this long
CLOSE_WARNING_S = 3            # spoken/shown warning before a tray closes, so hands are clear

# ---- ward monitoring ----
SAMPLE_EVERY_S = 10            # one history point every 10 s
HISTORY_S = 3 * 3600           # keep 3 hours in memory (about 1,080 points)
SUMMARY_WINDOW_S = 3600        # summaries describe the last hour
TREND_SPAN_S = 15 * 60         # "rising / falling" compares with 15 minutes ago
TELEMETRY_STALE_S = 10
BODY_PRESENT_C = 35.0          # below this nobody is in front of the sensor (an empty room can read ~34 C)
BODY_ELEVATED_C = 37.3
BODY_FEVER_C = 38.0
BODY_ALERT_SAMPLES = 3         # 3 consecutive fever readings (30 s) before alerting
MED_BAY_MAX_C = 25.0           # common "store below 25 C" label limit
MED_BAY_MAX_H = 70.0
BAY_ALERT_AFTER_S = 10 * 60    # sustained 10 minutes before alerting
ALERT_COOLDOWN_S = {'fever': 15 * 60, 'med_temp': 60 * 60, 'med_hum': 60 * 60}
REPORT_WORDS = ('summar', 'trend', 'report', 'handover', 'hand over', 'overview',
                'how is', "how's", 'status', 'what happened', 'last hour', 'vital',
                'temperature', 'bay', 'patient')

SYSTEM_PROMPT = """You are the Ward Agent of ARM 2026, a semi-autonomous delivery robot in an infectious disease ward. You help the nurse in two ways.

1. TASKS. Turn an instruction into a short plan using ONLY these actions:
{"action":"navigate","location":"<one of the known locations>"}
{"action":"tray","tray":"MED" or "FOOD","state":"OPEN" or "CLOSE"}
{"action":"wait","seconds":<1-120>}
{"action":"collect","tray":"MED" or "FOOD"}   (keep the open tray open until the patient has taken the item, up to 6 minutes)
Rules:
- Use only location names from the known list. Never invent one.
- Open a tray only after navigating to the patient, and close it before moving on.
- For a delivery to a patient, after opening the tray use collect (not wait), then close the tray, then go back to base. Use wait only when the nurse gives a time.
- For medicine and food together: open MED, collect MED, close MED, then open FOOD, collect FOOD, close FOOD, then go back to base.
- Open only one tray at a time. MED is medication, FOOD is meals.
- You cannot drive manually, switch UV or the sanitiser, or give medical advice or diagnoses. If asked, explain politely and return an empty plan.
- If the instruction is unclear or names an unknown place, ask one short question and return an empty plan.

2. WARD INFORMATION. When the nurse asks about the patient, the bays, trends, alerts or what has happened, answer from WARD DATA only and return an empty plan.
- Quote the numbers exactly as given. Never invent or estimate a reading, and say plainly when there is no data.
- Describe what the readings show, never a diagnosis. Body temperature is a non-contact screening estimate, not a clinical measurement: for anything raised, advise checking the patient and confirming with a clinical thermometer.
- Put the most important point first. Use 2 to 5 short sentences, or up to 6 short lines for a handover summary.

Do not explain your reasoning. Respond with ONE JSON object and nothing else:
{"reply":"<your answer to the nurse>","plan":[...actions, or empty...]}"""


def load_env(path):
    cfg = {}
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith('#') and '=' in line:
                    k, v = line.split('=', 1)
                    cfg[k.strip()] = v.strip()
    except OSError:
        pass
    for k in ('LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL', 'LLM_MODEL_REPORT'):
        if os.environ.get(k):
            cfg[k] = os.environ[k]
    return cfg


def norm(s):
    return re.sub(r'[^a-z0-9]', '', str(s).lower())


def num(v):
    try:
        f = float(v)
        return None if math.isnan(f) else f
    except (TypeError, ValueError):
        return None


def hhmm(t):
    return time.strftime('%H:%M', time.localtime(t))


def extract_json(text):
    """Return the last complete {...} object in text that holds a reply or plan."""
    if not text:
        return None
    found = None
    i, n = 0, len(text)
    while i < n:
        if text[i] != '{':
            i += 1
            continue
        depth, in_str, esc, end = 0, False, False, None
        for j in range(i, n):
            c = text[j]
            if in_str:
                if esc:
                    esc = False
                elif c == '\\':
                    esc = True
                elif c == '"':
                    in_str = False
            elif c == '"':
                in_str = True
            elif c == '{':
                depth += 1
            elif c == '}':
                depth -= 1
                if depth == 0:
                    end = j
                    break
        if end is None:
            break
        try:
            obj = json.loads(text[i:end + 1])
            if isinstance(obj, dict) and ('reply' in obj or 'plan' in obj):
                found = obj
                i = end + 1
                continue
        except ValueError:
            pass
        i += 1
    return found


class WardMonitor:
    """Rolling sensor history, trend maths, event log and fixed-limit alerts.

    Everything numeric is computed here, never by the language model, so a
    summary can only ever quote numbers that the sensors actually produced."""

    def __init__(self):
        self.hist = collections.deque()          # (t, {body, med_t, med_h, food_t, food_h})
        self.events = collections.deque(maxlen=60)
        self.last = {}
        self.last_rx = 0.0
        self.last_sample = 0.0
        self.prev = {}
        self.san_doses = 0
        self.fever_run = 0
        self.med_hot_since = None
        self.med_wet_since = None
        self.alert_at = {}
        self.active = {}                         # alert key -> text
        self.lock = threading.Lock()

    # ---- input ----
    def update(self, tel, now=None):
        """Called for every telemetry message. Returns a list of new alert texts."""
        now = now or time.time()
        alerts = []
        with self.lock:
            self.last, self.last_rx = tel, now
            self.edges(tel, now)
            if now - self.last_sample >= SAMPLE_EVERY_S:
                self.last_sample = now
                self.hist.append((now, {k: num(tel.get(k)) for k in
                                        ('body', 'med_t', 'med_h', 'food_t', 'food_h')}))
                while self.hist and now - self.hist[0][0] > HISTORY_S:
                    self.hist.popleft()
                alerts = self.check_alerts(tel, now)
        return alerts

    def log(self, text, now=None):
        with self.lock:
            self.events.append((now or time.time(), text))

    def edges(self, tel, now):
        def edge(key, on_text, off_text=None):
            v = tel.get(key)
            if v is None:
                return
            p = self.prev.get(key)
            if p is not None and bool(v) != bool(p):
                if v and on_text:
                    self.events.append((now, on_text))
                if not v and off_text:
                    self.events.append((now, off_text))
            self.prev[key] = v
        edge('med_tray', 'medicine tray opened', 'medicine tray closed')
        edge('food_tray', 'food tray opened', 'food tray closed')
        edge('estop', 'emergency stop pressed', 'emergency stop cleared')
        s = tel.get('san')
        if s and not self.prev.get('san'):
            self.san_doses += 1
            self.events.append((now, 'hand sanitiser dispensed'))
        self.prev['san'] = s
        m = tel.get('mode')
        if m and self.prev.get('mode') and m != self.prev['mode']:
            self.events.append((now, 'transmitter switched to ' + m))
        if m:
            self.prev['mode'] = m

    def check_alerts(self, tel, now):
        out = []
        body = num(tel.get('body'))
        if body is not None and body >= BODY_FEVER_C:
            self.fever_run += 1
        else:
            self.fever_run = 0
            self.active.pop('fever', None)
        if self.fever_run >= BODY_ALERT_SAMPLES:
            out += self.raise_alert('fever', now,
                f'Body temperature reading {body:.1f} °C (non-contact estimate). '
                'Please check the patient and confirm with a clinical thermometer.')

        med_t, med_h = num(tel.get('med_t')), num(tel.get('med_h'))
        if med_t is not None and med_t > MED_BAY_MAX_C:
            self.med_hot_since = self.med_hot_since or now
            if now - self.med_hot_since >= BAY_ALERT_AFTER_S:
                out += self.raise_alert('med_temp', now,
                    f'Medicine bay has been above {MED_BAY_MAX_C:.0f} °C for '
                    f'{(now - self.med_hot_since) / 60:.0f} min (now {med_t:.0f} °C). '
                    'Check the storage label of what is inside.')
        else:
            self.med_hot_since = None
            self.active.pop('med_temp', None)
        if med_h is not None and med_h > MED_BAY_MAX_H:
            self.med_wet_since = self.med_wet_since or now
            if now - self.med_wet_since >= BAY_ALERT_AFTER_S:
                out += self.raise_alert('med_hum', now,
                    f'Medicine bay humidity has been above {MED_BAY_MAX_H:.0f}% for '
                    f'{(now - self.med_wet_since) / 60:.0f} min (now {med_h:.0f}%).')
        else:
            self.med_wet_since = None
            self.active.pop('med_hum', None)
        return out

    def raise_alert(self, key, now, text):
        self.active[key] = text
        last = self.alert_at.get(key)
        if last is not None and now - last < ALERT_COOLDOWN_S[key]:
            return []
        self.alert_at[key] = now
        self.events.append((now, 'ALERT: ' + text))
        return [text]

    # ---- summary for the model ----
    def series(self, key, now, since):
        return [(t, v[key]) for t, v in self.hist if t >= since and v[key] is not None]

    def describe(self, key, now, unit, step, present_only=False):
        pts = self.series(key, now, now - SUMMARY_WINDOW_S)
        if present_only:
            pts = [(t, v) for t, v in pts if v >= BODY_PRESENT_C]
        if not pts:
            return None
        vals = [v for _, v in pts]
        latest_t, latest = pts[-1]
        txt = (f'latest {latest:.1f}{unit} at {hhmm(latest_t)}; '
               f'range {min(vals):.1f} to {max(vals):.1f}{unit}; average {sum(vals) / len(vals):.1f}{unit}')
        def word(d):
            d = round(d, 1)                      # judge the number the nurse will read
            return 'rising' if d >= step else 'falling' if d <= -step else 'stable'
        recent = [v for t, v in pts if latest_t - t <= 120]
        old = [v for t, v in pts if TREND_SPAN_S - 120 <= latest_t - t <= TREND_SPAN_S + 120]
        if old and recent:
            d = sum(recent) / len(recent) - sum(old) / len(old)
            txt += f'; last 15 min {word(d)} ({d:+.1f}{unit})'
        else:
            txt += '; not enough history yet for a 15-minute trend'
        first = [v for t, v in pts if t - pts[0][0] <= 120]
        if recent and first and latest_t - pts[0][0] > TREND_SPAN_S + 120:
            d = sum(recent) / len(recent) - sum(first) / len(first)
            txt += f'; since {hhmm(pts[0][0])} {word(d)} ({d:+.1f}{unit})'
        return txt, pts

    def summary(self, now=None):
        now = now or time.time()
        with self.lock:
            if not self.hist:
                return 'WARD DATA: no sensor readings received yet.'
            span = (now - self.hist[0][0]) / 60
            lines = [f'WARD DATA (computed by the robot from its own sensors; time now {hhmm(now)}; '
                     f'readings cover the last {min(span, SUMMARY_WINDOW_S / 60):.0f} min)']
            if now - self.last_rx > TELEMETRY_STALE_S:
                lines.append(f'WARNING: no live sensor data since {hhmm(self.last_rx)}.')

            b = self.describe('body', now, ' °C', 0.3, present_only=True)
            lines.append('Patient body temperature (non-contact screening estimate; counted only when '
                         'someone is in front of the sensor):')
            if b:
                txt, pts = b
                mins = len(pts) * SAMPLE_EVERY_S / 60
                hi = [v for _, v in pts if v >= BODY_ELEVATED_C]
                fev = [v for _, v in pts if v >= BODY_FEVER_C]
                lines.append(f'  {txt}; about {mins:.0f} min of readings; '
                             f'{len(hi) * SAMPLE_EVERY_S / 60:.0f} min at or above {BODY_ELEVATED_C} °C; '
                             f'{len(fev) * SAMPLE_EVERY_S / 60:.0f} min at or above {BODY_FEVER_C} °C')
            else:
                lines.append('  no one was in front of the sensor in this period, so there is no reading')

            for name, kt, kh in (('Medicine bay', 'med_t', 'med_h'), ('Food bay', 'food_t', 'food_h')):
                t = self.describe(kt, now, ' °C', 1.0)
                h = self.describe(kh, now, '%', 5.0)
                lines.append(f'{name}: temperature ' + (t[0] if t else 'no data') +
                             ' | humidity ' + (h[0] if h else 'no data'))
            if self.med_hot_since:
                lines.append(f'  medicine bay above {MED_BAY_MAX_C:.0f} °C since {hhmm(self.med_hot_since)}')

            last = self.last
            trays = []
            for k, n in (('med_tray', 'medicine'), ('food_tray', 'food')):
                if last.get(k) is not None:
                    trays.append(f'{n} {"OPEN" if last.get(k) else "closed"}')
            if trays:
                lines.append('Trays now: ' + ', '.join(trays))
            if last.get('mode'):
                lines.append('Drive mode: ' + str(last.get('mode')))
            lines.append(f'Hand sanitiser doses since the agent started: {self.san_doses}')
            lines.append('Active alerts: ' + ('; '.join(self.active.values()) if self.active else 'none'))
            recent = [e for e in self.events if now - e[0] <= SUMMARY_WINDOW_S][-12:]
            lines.append('Recent events:' if recent else 'Recent events: none in the last hour')
            lines += [f'  {hhmm(t)} {txt}' for t, txt in recent]
            return '\n'.join(lines)


class WardAgent(Node):
    def __init__(self):
        super().__init__('ward_agent')
        self.cfg = load_env(ENV_FILE)
        for k in ('LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL'):
            if not self.cfg.get(k):
                raise SystemExit(f'Missing {k} in {ENV_FILE}')
        self.report_model = self.cfg.get('LLM_MODEL_REPORT') or self.cfg['LLM_MODEL']

        self.monitor = WardMonitor()
        self.locations = []
        self.busy = False
        self.thinking_off = {}           # model -> whether the "no thinking" switch is accepted
        self.cancel_evt = threading.Event()
        self.collected_evt = threading.Event()
        self.waiting_tray = None
        self.lock = threading.Lock()

        self.reply_pub = self.create_publisher(String, '/arm/agent/reply', 10)
        self.cmd_pub = self.create_publisher(String, '/arm/command', 10)
        self.create_subscription(String, '/arm/agent/request', self.on_request, 10)
        self.create_subscription(String, '/arm/agent/cancel', self.on_cancel, 10)
        self.create_subscription(String, '/arm/agent/collected', self.on_collected, 10)
        self.create_subscription(String, '/arm/telemetry', self.on_telemetry, 10)
        self.nav = ActionClient(self, NavigateToPose, 'navigate_to_pose')

        self.reload_locations()
        self.get_logger().info(
            f"Ward Agent ready. Task model {self.cfg['LLM_MODEL']}, report model {self.report_model}. "
            f"Locations: {[l['name'] for l in self.locations]}")

    # ---------- inputs ----------
    def on_telemetry(self, msg):
        try:
            tel = json.loads(msg.data)
        except ValueError:
            return
        if not isinstance(tel, dict):
            return
        for text in self.monitor.update(tel):
            self.say(text, state='alert')    # fixed-limit alerts: no AI involved

    def on_cancel(self, _msg):
        self.cancel_evt.set()
        self.say('Cancel received.', state='cancelling')

    def on_collected(self, msg):
        tray = str(getattr(msg, 'data', '') or '').strip().upper()
        if not self.busy or not self.waiting_tray:
            return
        if tray in TRAYS and tray != self.waiting_tray:
            self.get_logger().info(f'Ignoring confirmation for the {tray} tray (the {self.waiting_tray} tray is open)')
            return
        self.collected_evt.set()
        self.get_logger().info(f'Collection of the {self.waiting_tray} tray confirmed')

    def on_request(self, msg):
        text = msg.data.strip()
        if not text:
            return
        if norm(text) in STOP_WORDS:          # stop never waits for the AI
            self.cancel_evt.set()
            self.say('Stopping now.', state='cancelling')
            return
        with self.lock:
            if self.busy and norm(text) in COLLECT_WORDS:   # "taken" while a tray waits at the bed
                if self.waiting_tray:
                    self.collected_evt.set()
                return
            if self.busy:
                self.say('I am busy with a task. Say "stop" to cancel it first.', state='busy')
                return
            self.busy = True
            self.cancel_evt.clear()           # fresh task: cleared only HERE, never later
            self.collected_evt.clear()
        threading.Thread(target=self.work, args=(text,), daemon=True).start()

    # ---------- main flow ----------
    def work(self, text):
        try:
            self.say(f'Thinking about: "{text}"', state='thinking')
            self.reload_locations()
            try:
                answer = self.ask_llm(text)
            except Exception as e:
                if self.cancel_evt.is_set():
                    self.say('Task cancelled before it started.', state='cancelled')
                else:
                    self.say(f'AI service problem ({e}). The robot is unaffected.', state='error')
                return
            if self.cancel_evt.is_set():      # stop arrived while the AI was thinking
                self.say('Task cancelled before it started.', state='cancelled')
                return
            reply = str(answer.get('reply', '')).strip() or 'OK.'
            plan, why = self.validate(answer.get('plan', []))
            if plan is None:
                self.say(f'{reply} I did not run it: safety check failed, {why}.',
                         state='rejected')
                return
            if not plan:
                self.say(reply, state='answered')
                return
            self.say(reply, state='planned', plan=plan)
            self.monitor.log('task started: ' + text[:60])
            self.run_plan(plan)
        except Exception as e:                # never leave the agent stuck "busy"
            self.close_trays()
            self.say(f'Internal error ({e}). Trays closed.', state='error')
        finally:
            with self.lock:
                self.busy = False

    def call_llm(self, messages, model, max_tokens=LLM_MAX_TOKENS):
        body = {
            'model': model,
            'temperature': 0.2,
            'max_tokens': max_tokens,
            'messages': messages,
        }
        off = self.thinking_off.get(model, True)
        if off:
            body['chat_template_kwargs'] = {'enable_thinking': False}
        req = urllib.request.Request(
            self.cfg['LLM_BASE_URL'].rstrip('/') + '/chat/completions',
            data=json.dumps(body).encode(),
            headers={'Authorization': 'Bearer ' + self.cfg['LLM_API_KEY'],
                     'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=LLM_TIMEOUT_S) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code in (400, 422) and off:
                # provider refused the thinking switch for this model: drop it and retry
                self.thinking_off[model] = False
                self.get_logger().warn(f'Thinking switch refused for {model}, retrying without it')
                return self.call_llm(messages, model, max_tokens)
            raise RuntimeError(f'HTTP {e.code}')

    def is_report(self, text):
        t = text.lower()
        return any(w in t for w in REPORT_WORDS)

    def ask_llm(self, text):
        names = [l['name'] for l in self.locations]
        user = (f'Known locations: {json.dumps(names)}\n\n'
                f'{self.monitor.summary()}\n\n'
                f'Nurse: {text}')
        messages = [{'role': 'system', 'content': SYSTEM_PROMPT},
                    {'role': 'user', 'content': user}]
        models = [self.cfg['LLM_MODEL']]
        if self.is_report(text) and self.report_model != self.cfg['LLM_MODEL']:
            models = [self.report_model, self.cfg['LLM_MODEL']]   # fall back if the big model is busy
        last_err = None
        for model in models:
            try:
                return self.ask_model(messages, model)
            except Exception as e:
                last_err = e
                if self.cancel_evt.is_set():
                    raise
                self.get_logger().warn(f'{model} failed ({e}), trying the next model')
        raise last_err

    def ask_model(self, messages, model):
        for attempt in (1, 2):
            if self.cancel_evt.is_set():
                raise RuntimeError('cancelled')
            t0 = time.time()
            data = self.call_llm(messages, model)
            choice = (data.get('choices') or [{}])[0]
            msg = choice.get('message') or {}
            content = msg.get('content') or ''
            reasoning = msg.get('reasoning_content') or ''
            self.get_logger().info(
                f'{model} answered in {time.time() - t0:.1f}s '
                f"(attempt {attempt}, finish={choice.get('finish_reason')})")
            obj = extract_json(content) or extract_json(reasoning)
            if obj is not None:
                return obj
            self.get_logger().warn(f'No plan JSON in reply: {content[:200]!r}')
            messages = messages + [
                {'role': 'assistant', 'content': content[:500] or '(empty)'},
                {'role': 'user', 'content': 'Reply again with ONLY the JSON object, no other text.'}]
        raise RuntimeError('the model did not return a plan')

    # ---------- safety gate ----------
    def find_location(self, name):
        n = norm(name)
        if not n:
            return None
        for l in self.locations:
            if norm(l['name']) == n:
                return l
        return None

    def validate(self, plan):
        if plan is None:
            return [], None
        if not isinstance(plan, list):
            return None, 'the plan was not a list'
        if len(plan) > MAX_STEPS:
            return None, f'the plan has {len(plan)} steps, the limit is {MAX_STEPS}'
        out, arrived, open_tray = [], False, None
        for i, s in enumerate(plan, 1):
            a = str(s.get('action', '')).lower() if isinstance(s, dict) else ''
            if a == 'navigate':
                if open_tray:
                    return None, f'step {i} would drive with the {open_tray} tray open'
                loc = self.find_location(s.get('location'))
                if not loc:
                    return None, f'step {i} names an unknown location "{s.get("location")}"'
                out.append({'action': 'navigate', 'location': loc})
                arrived = True
            elif a == 'tray':
                tray = str(s.get('tray', '')).upper()
                state = str(s.get('state', '')).upper()
                if tray not in TRAYS or state not in ('OPEN', 'CLOSE'):
                    return None, f'step {i} is not a valid tray command'
                if state == 'OPEN':
                    if not arrived:
                        return None, f'step {i} opens a tray before arriving anywhere'
                    if open_tray:
                        return None, f'step {i} opens a second tray'
                    open_tray = tray
                elif open_tray == tray:
                    open_tray = None
                out.append({'action': 'tray', 'tray': tray, 'state': state})
            elif a == 'wait':
                try:
                    sec = float(s.get('seconds', DEFAULT_WAIT_S))
                except (TypeError, ValueError):
                    return None, f'step {i} has an invalid wait time'
                if not 0 < sec <= MAX_WAIT_S:
                    return None, f'step {i} waits {sec:g}s, the limit is {MAX_WAIT_S}s'
                out.append({'action': 'wait', 'seconds': sec})
            elif a == 'collect':
                tray = str(s.get('tray', '') or open_tray or '').upper()
                if not open_tray or tray != open_tray:
                    return None, f'step {i} waits for collection but the {tray or "named"} tray is not open'
                out.append({'action': 'collect', 'tray': tray})
            else:
                return None, f'step {i} uses a forbidden action "{a}"'
        if open_tray:                          # never leave a tray open
            out.append({'action': 'wait', 'seconds': DEFAULT_WAIT_S})
            out.append({'action': 'tray', 'tray': open_tray, 'state': 'CLOSE'})
        if len(out) > MAX_STEPS + 2:
            return None, 'the plan is too long'
        return out, None

    # ---------- execution ----------
    def run_plan(self, plan):
        where = 'base'
        for i, s in enumerate(plan, 1):
            if self.cancel_evt.is_set():
                self.close_trays()
                self.say('Task cancelled. Trays closed.', state='cancelled')
                self.monitor.log('task cancelled')
                return
            self.say(f'Step {i}/{len(plan)}: {self.describe(s)}', state='running', step=i)
            ok, why = True, ''
            if s['action'] == 'navigate':
                ok, why = self.navigate(s['location'])
                if ok:
                    where = s['location']['name']
                    self.monitor.log('arrived at ' + where)
            elif s['action'] == 'tray':
                self.send(f"TRAY {s['tray']} {s['state']}")
                time.sleep(1.0)
            elif s['action'] == 'wait':
                if self.cancel_evt.wait(s['seconds']):
                    ok, why = False, 'cancelled'
            elif s['action'] == 'collect':
                ok, why = self.wait_for_collection(where, s['tray'], i)
            if not ok:
                self.close_trays()
                self.say(f'Stopped at step {i}: {why}. Trays closed.', state='failed')
                self.monitor.log(f'task stopped at step {i}: {why}')
                return
        self.say('Task complete.', state='done')
        self.monitor.log('task complete')

    def wait_for_collection(self, where, tray, step):
        """Keep the tray open until someone confirms the item was taken, or the time limit passes.
        Either way the plan then continues (close the tray, return to base)."""
        self.collected_evt.clear()           # each tray needs its own confirmation
        self.waiting_tray = tray
        self.say(f'Waiting at {where} for the {tray} tray to be collected '
                 f'(up to {COLLECT_TIMEOUT_S // 60} min).', state='waiting', step=step, tray=tray)
        deadline = time.time() + COLLECT_TIMEOUT_S
        try:
            while True:
                if self.cancel_evt.is_set():
                    return False, 'cancelled'
                if self.collected_evt.is_set():
                    self.monitor.log(f'{tray} tray collected at {where}')
                    self.say(f'Collected. Closing the {tray} tray in {CLOSE_WARNING_S} seconds.',
                             state='collected', step=step, tray=tray)
                    break
                if time.time() >= deadline:
                    self.monitor.log(f'{tray} tray NOT collected at {where}')
                    self.say(f'Not collected within {COLLECT_TIMEOUT_S // 60} minutes. Closing the {tray} '
                             f'tray in {CLOSE_WARNING_S} seconds.', state='not_collected', step=step, tray=tray)
                    break
                time.sleep(0.2)
        finally:
            self.waiting_tray = None
        if self.cancel_evt.wait(CLOSE_WARNING_S):   # give hands time to clear the tray
            return False, 'cancelled'
        return True, ''

    def navigate(self, loc):
        if not self.nav.wait_for_server(timeout_sec=5.0):
            return False, 'Nav2 is not running'
        goal = NavigateToPose.Goal()
        p = goal.pose
        p.header.frame_id = 'map'
        p.header.stamp = self.get_clock().now().to_msg()
        p.pose.position.x = float(loc['x'])
        p.pose.position.y = float(loc['y'])
        th = float(loc.get('th', 0.0))
        p.pose.orientation.z = math.sin(th / 2.0)
        p.pose.orientation.w = math.cos(th / 2.0)

        fut = self.nav.send_goal_async(goal)
        if not self.wait_future(fut, 15.0):
            return False, 'Nav2 did not respond'
        gh = fut.result()
        if gh is None or not gh.accepted:
            return False, 'Nav2 rejected the goal'
        res = gh.get_result_async()
        t0 = time.time()
        while not res.done():
            if self.cancel_evt.is_set():
                gh.cancel_goal_async()
                return False, 'cancelled'
            if time.time() - t0 > NAV_TIMEOUT_S:
                gh.cancel_goal_async()
                return False, 'navigation timed out'
            time.sleep(0.2)
        status = res.result().status
        if status == GoalStatus.STATUS_SUCCEEDED:
            return True, ''
        return False, f'navigation ended with status {status}'

    def wait_future(self, fut, timeout):
        t0 = time.time()
        while not fut.done():
            if time.time() - t0 > timeout:
                return False
            time.sleep(0.05)
        return True

    # ---------- helpers ----------
    def reload_locations(self):
        for path in glob.glob('/ws/**/locations.json', recursive=True):
            try:
                with open(path) as f:
                    data = json.load(f)
                items = data.get('list', []) if isinstance(data, dict) else data
                self.locations = [l for l in items if isinstance(l, dict) and 'name' in l]
                return
            except (OSError, ValueError):
                continue

    def close_trays(self):
        for t in TRAYS:
            self.send(f'TRAY {t} CLOSE')

    def send(self, line):
        self.cmd_pub.publish(String(data=line))
        self.get_logger().info(f'-> Mega: {line}')

    def describe(self, s):
        if s['action'] == 'navigate':
            return f"going to {s['location']['name']}"
        if s['action'] == 'tray':
            return f"{s['state'].lower()} {s['tray']} tray"
        if s['action'] == 'collect':
            return f"wait for the {s['tray']} tray to be collected"
        return f"waiting {s['seconds']:.0f}s"

    def say(self, text, state='info', plan=None, step=None, tray=None):
        msg = {'state': state, 'text': text}
        if tray is not None:
            msg['tray'] = tray
        if plan is not None:
            msg['plan'] = [self.describe(s) for s in plan]
        if step is not None:
            msg['step'] = step
        self.reply_pub.publish(String(data=json.dumps(msg)))
        self.get_logger().info(f'[{state}] {text}')


def main():
    rclpy.init()
    node = WardAgent()
    ex = MultiThreadedExecutor()
    ex.add_node(node)
    try:
        ex.spin()
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == '__main__':
    main()
