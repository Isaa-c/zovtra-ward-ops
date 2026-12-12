// Zovtra Ward Ops: pure logic (no Forge calls). Unit-tested in test/core.test.mjs.

export const LIMITS = {
  historyMax: 360,            // samples kept (6 h at 1 per minute)
  eventsMax: 200,
  tasksMax: 50,
  bodyPresentMin: 35.0,       // below this the patient sensor is not on a person (rooms in Ghana read up to ~34 C)
  feverC: 38.0,
  feverSamples: 3,            // consecutive readings at or above feverC
  bayTempMaxC: 25.0,
  bayHumidityMax: 70.0,
  bayBreachMinutes: 10,
  batteryLowPct: 20,
  alertCooldownMin: 30,
  staleSeconds: 120,          // live robot is "offline" after this
};

export const SEVERITY = { info: 'info', warning: 'warning', critical: 'critical' };

const round1 = (v) => Math.round(v * 10) / 10;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------- telemetry ----------

/** Normalise a raw telemetry sample from the robot. Unknown fields are dropped. */
export function normaliseSample(raw, nowMs) {
  const t = Date.parse(raw?.ts) || nowMs;
  const num = (v) => (isNum(Number(v)) && v !== null && v !== '' ? Number(v) : null);
  const s = {
    ts: new Date(t).toISOString(),
    bodyTemp: num(raw?.bodyTemp),
    bayTemp: num(raw?.bayTemp),
    bayHumidity: num(raw?.bayHumidity),
    battery: num(raw?.battery),
  };
  if (s.bodyTemp !== null && s.bodyTemp < LIMITS.bodyPresentMin) s.bodyTemp = null;
  return s;
}

export function pushHistory(history, sample) {
  const h = Array.isArray(history) ? history.slice() : [];
  h.push(sample);
  h.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  return h.slice(-LIMITS.historyMax);
}

/**
 * Check fixed-limit alerts on the latest history.
 * Returns a list of {type, severity, title, detail}. Cooldown is applied by the caller.
 */
/** Medicine storage limit: 25 °C (standard "store below 25 °C") or 30 °C (tropical "store below 30 °C" labelling). */
export const BAY_LIMIT_CHOICES = [25, 30];
export function limitsFor(config = {}) {
  const t = Number(config.bayTempMaxC);
  return { ...LIMITS, bayTempMaxC: BAY_LIMIT_CHOICES.includes(t) ? t : LIMITS.bayTempMaxC };
}

export function detectAlerts(history, state = {}, L = LIMITS) {
  const alerts = [];
  if (!history.length) return alerts;
  const last = history[history.length - 1];

  // Fever: last N body readings (when present) all at or above limit.
  const body = history.filter((s) => isNum(s.bodyTemp)).slice(-L.feverSamples);
  if (body.length === L.feverSamples && body.every((s) => s.bodyTemp >= L.feverC)) {
    alerts.push({
      type: 'fever',
      severity: SEVERITY.critical,
      title: `Patient temperature ${round1(body[body.length - 1].bodyTemp)} °C`,
      detail: `Body temperature has been at or above ${L.feverC} °C for ${L.feverSamples} readings in a row (${body.map((s) => round1(s.bodyTemp)).join(', ')} °C). Please check the patient.`,
    });
  }

  // Medicine bay out of range for the whole breach window.
  const windowStart = Date.parse(last.ts) - L.bayBreachMinutes * 60000;
  const win = history.filter((s) => Date.parse(s.ts) >= windowStart);
  const spanMin = win.length ? (Date.parse(last.ts) - Date.parse(win[0].ts)) / 60000 : 0;
  if (win.length >= 2 && spanMin >= L.bayBreachMinutes - 1) {
    const hot = win.every((s) => isNum(s.bayTemp) && s.bayTemp > L.bayTempMaxC);
    const wet = win.every((s) => isNum(s.bayHumidity) && s.bayHumidity > L.bayHumidityMax);
    if (hot || wet) {
      const parts = [];
      if (hot) parts.push(`temperature ${round1(last.bayTemp)} °C (limit ${L.bayTempMaxC} °C)`);
      if (wet) parts.push(`humidity ${round1(last.bayHumidity)} % (limit ${L.bayHumidityMax} %)`);
      alerts.push({
        type: 'medbay',
        severity: SEVERITY.warning,
        title: `Medicine bay out of range`,
        detail: `For at least ${L.bayBreachMinutes} minutes the medicine bay ${parts.join(' and ')}. Check the medicine stored on the robot.`,
      });
    }
  }

  if (isNum(last.battery) && last.battery < L.batteryLowPct) {
    alerts.push({
      type: 'battery',
      severity: SEVERITY.warning,
      title: `Robot battery low (${Math.round(last.battery)} %)`,
      detail: `Send the robot back to base to charge before the next delivery.`,
    });
  }
  return alerts;
}

/** Drop alerts still in cooldown; returns {fire, cooldowns}. */
export function applyCooldown(alerts, cooldowns, nowMs) {
  const next = { ...(cooldowns || {}) };
  const fire = [];
  for (const a of alerts) {
    const lastMs = Date.parse(next[a.type] || 0) || 0;
    if (nowMs - lastMs >= LIMITS.alertCooldownMin * 60000) {
      fire.push(a);
      next[a.type] = new Date(nowMs).toISOString();
    }
  }
  return { fire, cooldowns: next };
}

// ---------- trends ----------

function trendWord(delta, step) {
  // judged on the value shown to the nurse (rounded), not the raw value
  const shown = Math.round(delta / step) * step;
  if (Math.abs(shown) < step / 2) return 'stable';
  return shown > 0 ? 'rising' : 'falling';
}

function seriesTrend(history, field, minutes, step, unit) {
  const pts = history.filter((s) => isNum(s[field]));
  if (!pts.length) return null;
  const last = pts[pts.length - 1];
  const lastMs = Date.parse(last.ts);
  const sinceMs = lastMs - minutes * 60000;
  const base = pts.find((s) => Date.parse(s.ts) >= sinceMs) || pts[0];
  const first = pts[0];
  const d = last[field] - base[field];
  const dAll = last[field] - first[field];
  const values = pts.map((s) => s[field]);
  return {
    now: round1(last[field]),
    unit,
    change: round1(d),
    word: trendWord(d, step),
    windowMin: Math.round((lastMs - Date.parse(base.ts)) / 60000),
    sinceStart: round1(dAll),
    sinceStartWord: trendWord(dAll, step),
    min: round1(Math.min(...values)),
    max: round1(Math.max(...values)),
  };
}

export function computeTrends(history, minutes = 15) {
  return {
    bodyTemp: seriesTrend(history, 'bodyTemp', minutes, 0.1, '°C'),
    bayTemp: seriesTrend(history, 'bayTemp', minutes, 0.1, '°C'),
    bayHumidity: seriesTrend(history, 'bayHumidity', minutes, 1, '%'),
    battery: seriesTrend(history, 'battery', minutes, 1, '%'),
    samples: history.length,
    from: history[0]?.ts || null,
    to: history[history.length - 1]?.ts || null,
  };
}

export function describeTrends(t) {
  const line = (label, x) =>
    x
      ? `${label}: ${x.now}${x.unit === '%' ? ' %' : ' °C'}, ${x.word} over the last ${x.windowMin} min (${x.change >= 0 ? '+' : ''}${x.change}), range ${x.min} to ${x.max}`
      : `${label}: no reading`;
  return [
    line('Patient temperature', t.bodyTemp),
    line('Medicine bay temperature', t.bayTemp),
    line('Medicine bay humidity', t.bayHumidity),
    line('Battery', t.battery),
  ].join('\n');
}

// ---------- events and tasks ----------

export function pushEvent(events, ev) {
  const list = Array.isArray(events) ? events.slice() : [];
  list.push(ev);
  return list.slice(-LIMITS.eventsMax);
}

export const TRAYS = { MED: 'medicine', FOOD: 'food', BOTH: 'medicine and food' };

/** The physical trays a delivery uses, in the order the robot opens them (one at a time). */
export function trayList(tray) {
  return tray === 'BOTH' ? ['MED', 'FOOD'] : [tray];
}

export function normaliseTray(v) {
  const s = String(v || '').trim().toUpperCase();
  if (['MED', 'MEDS', 'MEDICINE', 'MEDICATION', 'DRUG', 'DRUGS'].includes(s)) return 'MED';
  if (['FOOD', 'MEAL', 'MEALS', 'LUNCH', 'BREAKFAST', 'DINNER'].includes(s)) return 'FOOD';
  const k = s.replace(/[^A-Z]/g, '');
  if (['BOTH', 'MEDANDFOOD', 'MEDFOOD', 'FOODMED', 'FOODANDMED', 'MEDICINEANDFOOD', 'FOODANDMEDICINE', 'MEDICATIONANDFOOD', 'MEDICINEFOOD', 'FOODMEDICINE', 'ALL'].includes(k)) return 'BOTH';
  return null;
}

/** Match a free-text location to a known one ("bed 2" -> "Bed2"). */
export function matchLocation(input, known) {
  const key = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const k = key(input);
  if (!k) return null;
  return (known || []).find((loc) => key(loc) === k) || null;
}

export function taskRequestText(task) {
  if (task.kind === 'return') return `Go back to base`;
  return `Take the ${TRAYS[task.tray]} to ${task.location}`;
}

export const TASK_FLOW = ['queued', 'sent', 'moving', 'arrived', 'done'];
export const TASK_FINAL = ['done', 'failed', 'cancelled'];

export function updateTask(tasks, id, patch) {
  return (tasks || []).map((t) => (t.id === id ? { ...t, ...patch, updated: patch.updated || new Date(Date.now()).toISOString() } : t));
}

export function trimTasks(tasks) {
  const open = tasks.filter((t) => !TASK_FINAL.includes(t.status));
  const closed = tasks.filter((t) => TASK_FINAL.includes(t.status));
  return [...closed.slice(-(LIMITS.tasksMax - open.length)), ...open].slice(-LIMITS.tasksMax);
}

/** Map a ward agent reply (any JSON or text) to a task status. */
/**
 * Map a Ward Agent reply to a delivery status, or null for "no change".
 * The agent's own `state` field decides when present (thinking, planned, running, done, failed,
 * error, busy, answered, cancelling, cancelled, alert). Keyword matching is only a fallback for
 * plain-text replies.
 */
const AGENT_STATES = {
  done: 'done',
  cancelled: 'cancelled',
  failed: 'failed',
  error: 'failed',
  rejected: 'failed', // the agent's safety check refused the plan
  waiting: 'arrived', // at the bed, tray open, waiting for collection
  collected: null, // collection confirmed; the robot closes the tray, then reports done
  not_collected: null, // one tray was not taken in time; recorded, the delivery ends as failed when the robot is done
  busy: 'failed', // agent already running something else (e.g. a job from the operator dashboard)
  answered: 'failed', // agent replied but planned no robot action
  thinking: null,
  planned: null,
  cancelling: null,
  alert: null, // the agent's own limit alerts; the app raises its own from telemetry
};

export function statusFromReply(reply) {
  const obj = reply && typeof reply === 'object' ? reply : null;
  const state = obj && obj.state ? String(obj.state).toLowerCase() : null;
  const text = String(obj ? obj.text || obj.message || '' : reply || '').toLowerCase();
  if (state && state in AGENT_STATES) return AGENT_STATES[state];
  if (state === 'running') {
    // "Step 2/4: ..." - going to base or closing trays after arriving is not progress for the nurse.
    if (/\b(base|home|dock)\b/.test(text)) return null;
    if (/(open|tray|deliver|dispens)/.test(text)) return 'arrived';
    return 'moving';
  }
  const t = obj ? `${state || ''} ${text}` : text;
  if (/(cancel|stopped|abort)/.test(t)) return 'cancelled';
  if (/(fail|error|blocked|refus|cannot|can't|unable)/.test(t)) return 'failed';
  if (/(complete|done|finished|delivered|back at base)/.test(t)) return 'done';
  if (/(arriv|reached|tray open)/.test(t)) return 'arrived';
  if (/(moving|navigat|on (my|its) way|driving|heading)/.test(t)) return 'moving';
  return null;
}

// ---------- robot status ----------

export function robotStatus(state, mode, nowMs) {
  if (!state || !state.updated) return { online: false, label: 'No data yet', ageSec: null };
  const ageSec = Math.round((nowMs - Date.parse(state.updated)) / 1000);
  const online = mode === 'demo' ? true : ageSec <= LIMITS.staleSeconds;
  const label = !online ? 'Offline' : state.estop ? 'Emergency stop' : state.activity || 'Idle';
  return { online, label, ageSec };
}

// ---------- shift report ----------

export function buildShiftReport({ history, events, tasks, robotName, hours = 8, nowMs }) {
  const since = nowMs - hours * 3600000;
  const h = history.filter((s) => Date.parse(s.ts) >= since);
  const ev = events.filter((e) => Date.parse(e.ts) >= since);
  const tk = tasks.filter((t) => Date.parse(t.created) >= since);
  const t = computeTrends(h, 60);
  const done = tk.filter((x) => x.status === 'done').length;
  const failed = tk.filter((x) => x.status === 'failed').length;
  const alerts = ev.filter((e) => e.severity !== SEVERITY.info);
  const lines = [];
  lines.push(`Shift report for ${robotName}, last ${hours} h`);
  lines.push('');
  lines.push(`Deliveries: ${tk.length} requested, ${done} completed, ${failed} failed.`);
  lines.push(`Alerts: ${alerts.length}${alerts.length ? ' (' + alerts.map((a) => a.title).join('; ') + ')' : ''}.`);
  lines.push('');
  lines.push('Readings (trend over the last hour):');
  lines.push(describeTrends(t));
  return {
    title: `Ward robot shift report, ${new Date(nowMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    text: lines.join('\n'),
    stats: { requested: tk.length, done, failed, alerts: alerts.length, samples: h.length },
  };
}

// ---------- ADF helpers (Jira descriptions/comments) ----------

export function adf(text) {
  const paragraphs = String(text).split(/\n{2,}/);
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => ({
      type: 'paragraph',
      content: p.split('\n').flatMap((line, i, arr) => {
        const nodes = line ? [{ type: 'text', text: line }] : [];
        return i < arr.length - 1 ? [...nodes, { type: 'hardBreak' }] : nodes;
      }),
    })),
  };
}

// ---------- token check ----------

export function tokenMatches(given, expected) {
  if (!expected || typeof given !== 'string') return false;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
