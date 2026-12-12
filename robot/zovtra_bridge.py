#!/usr/bin/env python3
"""
Zovtra bridge: connects the ward robot (ROS 2) to Zovtra Ward Ops in Jira.

  /arm/telemetry  (std_msgs/String, JSON)  -> readings sent to Jira every minute
  /arm/locations  (std_msgs/String, JSON)  -> bed names sent to Jira
  Jira delivery   -> /arm/agent/request     (the Ward Agent plans it and runs it
                                             through its safety checks)
  /arm/agent/reply -> delivery progress back to the Jira work item
  Jira stop        -> /arm/agent/cancel

Settings come from /ws/agent/zovtra.env (or environment variables):
  ZOVTRA_URL=<web trigger URL from the Ward Robot page, Robot connection tab>
  ZOVTRA_TOKEN=<token from the same tab>
Optional: ZOVTRA_POLL_SEC (default 5), ZOVTRA_TELEMETRY_SEC (default 60)

Uses only the Python standard library and rclpy.
"""
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request

import rclpy
from rclpy.node import Node
from rclpy.qos import QoSProfile, ReliabilityPolicy, DurabilityPolicy
from std_msgs.msg import String

ENV_FILE = os.environ.get('ZOVTRA_ENV_FILE', '/ws/agent/zovtra.env')
FINAL = ('done', 'failed', 'cancelled')
TASK_TIMEOUT_SEC = 15 * 60


def load_env(path):
    vals = {}
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith('#') and '=' in line:
                    k, v = line.split('=', 1)
                    vals[k.strip()] = v.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    for k in ('ZOVTRA_URL', 'ZOVTRA_TOKEN', 'ZOVTRA_POLL_SEC', 'ZOVTRA_TELEMETRY_SEC'):
        if os.environ.get(k):
            vals[k] = os.environ[k]
    return vals


def num(v):
    try:
        f = float(v)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def robot_instruction(task):
    """Spell out the safe step order in the Ward Agent's own actions (navigate, tray, wait), so the
    plan always closes the tray before driving back. The agent's validator still checks it."""
    loc = task.get('location')
    tray = str(task.get('tray') or '').upper()
    if loc and tray in ('MED', 'FOOD'):
        name = 'medicine' if tray == 'MED' else 'food'
        return ('Take the %s to %s. Plan exactly these steps: navigate to %s; open the %s tray; '
                'collect %s; close the %s tray; navigate to base.' % (name, loc, loc, tray, tray, tray))
    if loc and tray == 'BOTH':
        return ('Take the medicine and food to %s. Plan exactly these steps: navigate to %s; '
                'open the MED tray; collect MED; close the MED tray; open the FOOD tray; collect FOOD; '
                'close the FOOD tray; navigate to base.' % (loc, loc))
    return task['text']


AGENT_STATES = {
    'done': 'done', 'cancelled': 'cancelled', 'failed': 'failed', 'error': 'failed',
    'busy': 'failed', 'answered': 'failed', 'rejected': 'failed',
    'waiting': 'arrived', 'collected': None, 'not_collected': None,
    'thinking': None, 'planned': None, 'cancelling': None, 'alert': None,
}


def status_from_reply(state, text):
    """Same rules as the Forge app (core.statusFromReply): the agent's state word decides."""
    st = (state or '').lower()
    t = (text or '').lower()
    if st in AGENT_STATES:
        return AGENT_STATES[st]
    if st == 'running':
        if re.search(r'\b(base|home|dock)\b', t):
            return None
        if re.search(r'(open|tray|deliver|dispens)', t):
            return 'arrived'
        return 'moving'
    t = (st + ' ' + t).strip()
    for status, words in (
        ('cancelled', ('cancel', 'stopped', 'abort')),
        ('failed', ('fail', 'error', 'blocked', 'refus', 'cannot', "can't", 'unable')),
        ('done', ('complete', 'done', 'finished', 'delivered', 'back at base')),
        ('arrived', ('arriv', 'reached', 'tray open')),
        ('moving', ('moving', 'navigat', 'on my way', 'on its way', 'driving', 'heading')),
    ):
        if any(w in t for w in words):
            return status
    return None


class ZovtraBridge(Node):
    def __init__(self, cfg):
        super().__init__('zovtra_bridge')
        self.url = cfg['ZOVTRA_URL']
        self.token = cfg['ZOVTRA_TOKEN']
        self.poll_sec = float(cfg.get('ZOVTRA_POLL_SEC', 5))
        self.tel_sec = float(cfg.get('ZOVTRA_TELEMETRY_SEC', 60))

        self.lock = threading.Lock()
        self.samples = []          # raw telemetry since last upload
        self.last_tel = {}
        self.locations = []
        self.task = None           # {'id','text','location','started','status'}
        self.activity = 'Idle'
        self.location = 'Base'

        self.create_subscription(String, '/arm/telemetry', self.on_telemetry, 10)
        loc_qos = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                             durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self.create_subscription(String, '/arm/locations', self.on_locations, loc_qos)
        self.create_subscription(String, '/arm/agent/reply', self.on_reply, 10)
        self.req_pub = self.create_publisher(String, '/arm/agent/request', 10)
        self.collected_pub = self.create_publisher(String, '/arm/agent/collected', 10)
        self.cancel_pub = None     # created on first use, matching the agent's type

        threading.Thread(target=self.http_loop, daemon=True).start()
        self.get_logger().info('Zovtra bridge running. Poll every %.0f s, readings every %.0f s'
                               % (self.poll_sec, self.tel_sec))
        self.get_logger().info('While idle it checks for new deliveries every %.0f s' % max(15.0, self.poll_sec))

    # ---------------- ROS side ----------------

    def on_telemetry(self, msg):
        try:
            t = json.loads(msg.data)
        except ValueError:
            return
        with self.lock:
            self.last_tel = t
            self.samples.append(t)

    def on_locations(self, msg):
        try:
            data = json.loads(msg.data)
        except ValueError:
            return
        items = data.get('list', []) if isinstance(data, dict) else data
        names = []
        for it in items or []:
            name = it if isinstance(it, str) else (it.get('name') or it.get('label') or it.get('id'))
            if name:
                names.append(str(name))
        with self.lock:
            self.locations = names

    def on_reply(self, msg):
        raw = msg.data
        text = raw
        state = None
        tray = None
        try:
            d = json.loads(raw)
            if isinstance(d, dict):
                text = str(d.get('text') or d.get('message') or d.get('reply') or raw)
                state = str(d.get('state') or d.get('status') or '') or None
                tray = d.get('tray')
        except ValueError:
            pass
        with self.lock:
            task = self.task
            if task:
                task['started'] = time.time()   # the agent is alive: long waits at the bed are fine
        if not task or state == 'alert':
            return  # no job running, or the agent's own limit alert (the app raises its own)
        status = status_from_reply(state, text)
        self.get_logger().info('Agent reply for task %s: %s -> %s' % (task['id'], text[:80], status))
        if status:
            self.set_activity(status, task, text)
        self.send_event({'type': 'agent_reply', 'taskId': task['id'],
                         'status': status, 'reply': {'state': state, 'text': text[:300], 'tray': tray}})
        if status in FINAL:
            with self.lock:
                self.task = None

    def set_activity(self, status, task, text):
        loc = task.get('location') or 'bed'
        with self.lock:
            if status == 'moving':
                self.activity, self.location = 'Delivering to %s' % loc, 'Corridor'
            elif status == 'arrived':
                self.activity, self.location = 'At %s, tray open' % loc, loc
            elif status in FINAL:
                self.activity = 'Idle'

    def publish_cancel(self):
        if self.cancel_pub is None:
            types = dict(self.get_topic_names_and_types()).get('/arm/agent/cancel', [])
            if 'std_msgs/msg/Empty' in types:
                from std_msgs.msg import Empty
                self.cancel_pub = (self.create_publisher(Empty, '/arm/agent/cancel', 10), Empty)
            else:
                self.cancel_pub = (self.create_publisher(String, '/arm/agent/cancel', 10), String)
            time.sleep(0.5)  # let the publisher connect
        pub, kind = self.cancel_pub
        m = kind()
        if kind is String:
            m.data = 'stop'
        for _ in range(3):
            pub.publish(m)
            time.sleep(0.1)
        self.get_logger().warn('Stop received from Jira: cancel sent to the Ward Agent')

    def send_request(self, task):
        m = String()
        m.data = robot_instruction(task)
        self.req_pub.publish(m)
        self.get_logger().info('Delivery from Jira: "%s"' % task['text'])

    # ---------------- HTTP side ----------------

    def post(self, body):
        req = urllib.request.Request(
            self.url, data=json.dumps(body).encode(), method='POST',
            headers={'Content-Type': 'application/json', 'x-zovtra-token': self.token})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.loads(r.read().decode() or '{}')
        except urllib.error.HTTPError as e:
            if e.code == 401:
                self.get_logger().error('Jira refused the token. Copy ZOVTRA_TOKEN again from the Robot connection tab.')
            else:
                self.get_logger().warn('Jira answered HTTP %d' % e.code)
        except Exception as e:  # network down, DNS, timeout
            self.get_logger().warn('Cannot reach Jira: %s' % e)
        return None

    def send_event(self, data):
        threading.Thread(target=self.post, args=({'type': 'event', 'data': data},), daemon=True).start()

    def build_telemetry(self):
        with self.lock:
            samples, self.samples = self.samples, []
            last = dict(self.last_tel)
            names = list(self.locations)
            activity, location = self.activity, self.location

        def avg(key, floor=None):
            vals = [num(s.get(key)) for s in samples]
            vals = [v for v in vals if v is not None and (floor is None or v >= floor)]
            return round(sum(vals) / len(vals), 2) if vals else None

        # Body temperature only counts when a person is in front of the sensor (35 °C or more; an empty room in Ghana can read about 34 °C).
        body = [num(s.get('body')) for s in samples]
        body = [v for v in body if v is not None and v >= 35.0]
        return {
            'bodyTemp': round(max(body), 2) if body else None,
            'bayTemp': avg('med_t'),
            'bayHumidity': avg('med_h'),
            'battery': None,  # no battery sensor on this robot
            'activity': activity,
            'location': location,
            'trays': {'MED': 'open' if last.get('med_tray') else 'closed',
                      'FOOD': 'open' if last.get('food_tray') else 'closed'},
            'estop': bool(last.get('estop', False)),
            'locations': names,
        }

    def http_loop(self):
        r = self.post({'type': 'ping'})
        if r and r.get('ok'):
            self.get_logger().info('Connected to Zovtra Ward Ops')
        # Tell the app we start with no job, so a delivery left over from before a restart is closed.
        self.post({'type': 'event', 'data': {'type': 'bridge_started'}})
        next_tel = time.time() + 5
        while rclpy.ok():
            now = time.time()
            if now >= next_tel:
                next_tel = now + self.tel_sec
                res = self.post({'type': 'telemetry', 'data': self.build_telemetry()})
                if res and res.get('ok') is False:
                    self.get_logger().warn('Jira: %s' % res.get('error'))
            work = self.post({'type': 'poll'})
            if work:
                if work.get('cancel'):
                    with self.lock:
                        self.task = None
                        self.activity = 'Stopped'
                    self.publish_cancel()
                col = work.get('collected') or {}
                new = []
                with self.lock:
                    if self.task is not None and col.get('id') == self.task['id']:
                        sent = self.task.setdefault('collected_sent', [])
                        new = [t for t in col.get('trays', []) if t not in sent]
                        sent.extend(new)
                for tray in new:   # each tray is confirmed once, in order
                    self.collected_pub.publish(String(data=tray))
                    self.get_logger().info('Collection of the %s tray confirmed in Jira' % tray)
                for t in work.get('tasks', []):
                    with self.lock:
                        self.task = {'id': t['id'], 'text': t['text'], 'location': t.get('location'),
                                     'started': now}
                        self.activity = 'Planning delivery to %s' % t.get('location')
                    self.send_request(t)
            with self.lock:
                stale = self.task and now - self.task['started'] > TASK_TIMEOUT_SEC
                task = self.task
            if stale:
                self.send_event({'type': 'agent_reply', 'taskId': task['id'], 'status': 'failed',
                                 'reply': {'text': 'No answer from the robot for 15 minutes'}})
                with self.lock:
                    self.task = None
            with self.lock:
                busy = self.task is not None
            # Check in often while a job runs (stop and Collected arrive quickly), less when idle.
            time.sleep(self.poll_sec if busy else max(15.0, self.poll_sec))


def main():
    cfg = load_env(ENV_FILE)
    if not cfg.get('ZOVTRA_URL') or not cfg.get('ZOVTRA_TOKEN'):
        print('Missing ZOVTRA_URL or ZOVTRA_TOKEN in %s' % ENV_FILE)
        return
    rclpy.init()
    node = ZovtraBridge(cfg)
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
