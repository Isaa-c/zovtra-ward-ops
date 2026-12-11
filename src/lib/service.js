// Zovtra Ward Ops: everything the web trigger, Rovo actions, UI and scheduler share.
import {
  LIMITS, limitsFor, SEVERITY, normaliseSample, pushHistory, detectAlerts, applyCooldown, computeTrends,
  describeTrends, pushEvent, normaliseTray, matchLocation, taskRequestText, updateTask, trimTasks,
  statusFromReply, robotStatus, buildShiftReport, TRAYS, TASK_FINAL,
} from './core';
import { DEMO_LOCATIONS, demoSamplesBetween, demoTaskProgress } from './demo';
import { loadAll, save, clearData } from './store';
import { createIssue, addComment, transitionToDone } from './jira';

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

function makeEvent(type, severity, title, detail = '', extra = {}) {
  return { id: newId(), ts: new Date(Date.now()).toISOString(), type, severity, title, detail, ...extra };
}

function knownLocations(db) {
  const fromRobot = db.state?.locations;
  if (Array.isArray(fromRobot) && fromRobot.length) return fromRobot;
  return DEMO_LOCATIONS;
}

/** Raise alerts found in history: event + Jira issue. Mutates db. */
async function raiseAlerts(db, nowMs, tsIso) {
  const found = detectAlerts(db.history, db.state, limitsFor(db.config));
  const { fire, cooldowns } = applyCooldown(found, db.cooldowns, nowMs);
  db.cooldowns = cooldowns;
  for (const a of fire) {
    const snap = db.history[db.history.length - 1];
    const body = `${a.detail}\n\nLatest reading at ${snap.ts}: patient ${snap.bodyTemp ?? 'n/a'} °C, medicine bay ${snap.bayTemp ?? 'n/a'} °C and ${snap.bayHumidity ?? 'n/a'} %, battery ${snap.battery ?? 'n/a'} %.\n\nCreated automatically by Zovtra Ward Ops from ${db.config.robotName} telemetry.`;
    const issue = await createIssue(db.config, {
      summary: `[Robot alert] ${a.title}`,
      description: body,
      labels: ['zovtra-robot', 'robot-alert', `alert-${a.type}`],
    });
    db.events = pushEvent(db.events, makeEvent(`alert_${a.type}`, a.severity, a.title, a.detail, { ...(tsIso ? { ts: tsIso } : {}), ...(issue ? { issueKey: issue.key, issueUrl: issue.url } : {}) }));
  }
  return fire.length;
}

/** Close the loop on a task: event, Jira comment, and Done transition on completion. */
async function setTaskStatus(db, task, status, message) {
  if (!task || task.status === status || TASK_FINAL.includes(task.status)) return;
  const RANK = { queued: 0, sent: 1, moving: 2, arrived: 3 };
  if (!TASK_FINAL.includes(status) && (RANK[status] ?? 0) < (RANK[task.status] ?? 0)) return; // never step backwards
  db.tasks = updateTask(db.tasks, task.id, { status });
  const sev = status === 'failed' ? SEVERITY.warning : SEVERITY.info;
  db.events = pushEvent(db.events, makeEvent(`task_${status}`, sev, message, '', { taskId: task.id, issueKey: task.issueKey, issueUrl: task.issueUrl }));
  if (['arrived', 'done', 'failed', 'cancelled'].includes(status) && task.issueKey) {
    await addComment(task.issueKey, `Robot update: ${message} (${new Date(Date.now()).toISOString()}).`);
    if (status === 'done') await transitionToDone(task.issueKey);
  }
  if (status === 'failed' && task.issueKey) {
    // keep the ticket open so a nurse follows up
  }
}

// ---------------- demo ----------------

async function advanceDemo(db, nowMs) {
  if (db.config.mode !== 'demo') return false;
  if (!db.config.demoStart) db.config.demoStart = new Date(nowMs - 140 * 60000).toISOString();
  const startMs = Date.parse(db.config.demoStart);
  const last = db.history[db.history.length - 1];
  const samples = demoSamplesBetween(last?.ts, nowMs, startMs, LIMITS.historyMax);
  for (const s of samples) {
    db.history = pushHistory(db.history, s);
    await raiseAlerts(db, Date.parse(s.ts), s.ts); // check each minute so short episodes are not missed
  }

  // progress open demo tasks
  for (const task of db.tasks.filter((t) => !TASK_FINAL.includes(t.status))) {
    for (const step of demoTaskProgress(task, nowMs)) {
      const fresh = db.tasks.find((t) => t.id === task.id);
      await setTaskStatus(db, fresh, step.status, step.message);
    }
  }
  const open = db.tasks.find((t) => !TASK_FINAL.includes(t.status) && t.status !== 'queued');
  const lastSample = db.history[db.history.length - 1];
  db.state = {
    ...(db.state || {}),
    updated: new Date(nowMs).toISOString(),
    battery: lastSample?.battery ?? null,
    activity: open ? (open.status === 'arrived' ? `At ${open.location}, tray open` : `Delivering ${TRAYS[open.tray]} to ${open.location}`) : 'Idle at base',
    location: open && ['arrived'].includes(open.status) ? open.location : open ? 'Corridor' : 'Base',
    trays: { MED: open?.status === 'arrived' && open.tray === 'MED' ? 'open' : 'closed', FOOD: open?.status === 'arrived' && open.tray === 'FOOD' ? 'open' : 'closed' },
    estop: false,
    locations: DEMO_LOCATIONS,
  };
  return true;
}

/** Load, run the demo clock, save. Used by every read path. */
async function loadFresh() {
  const db = await loadAll();
  const nowMs = Date.now();
  if (await advanceDemo(db, nowMs)) await save({ config: db.config, history: db.history, state: db.state, events: db.events, tasks: db.tasks, cooldowns: db.cooldowns });
  return { db, nowMs };
}

// ---------------- robot side (web trigger) ----------------

export async function ingestTelemetry(raw) {
  const db = await loadAll();
  const nowMs = Date.now();
  if (db.config.mode !== 'live') return { ok: false, error: 'App is in demo mode. Switch to Live mode in Zovtra Ward Ops settings.' };
  const sample = normaliseSample(raw, nowMs);
  db.history = pushHistory(db.history, sample);
  db.state = {
    ...(db.state || {}),
    updated: new Date(nowMs).toISOString(),
    battery: sample.battery ?? db.state?.battery ?? null,
    activity: typeof raw.activity === 'string' ? raw.activity.slice(0, 80) : db.state?.activity || 'Idle',
    location: typeof raw.location === 'string' ? raw.location.slice(0, 60) : db.state?.location || null,
    trays: raw.trays && typeof raw.trays === 'object' ? { MED: raw.trays.MED || 'closed', FOOD: raw.trays.FOOD || 'closed' } : db.state?.trays || null,
    estop: Boolean(raw.estop),
    locations: Array.isArray(raw.locations) ? raw.locations.map(String).slice(0, 30) : db.state?.locations || null,
  };
  if (raw.estop && !db.state.estopLogged) {
    db.state.estopLogged = true;
    const issue = await createIssue(db.config, {
      summary: '[Robot alert] Emergency stop pressed',
      description: `The emergency stop on ${db.config.robotName} was activated at ${db.state.updated}. Check the robot and the area around it before releasing it.`,
      labels: ['zovtra-robot', 'robot-alert', 'alert-estop'],
    });
    db.events = pushEvent(db.events, makeEvent('estop', SEVERITY.critical, 'Emergency stop pressed', '', issue ? { issueKey: issue.key, issueUrl: issue.url } : {}));
  }
  if (!raw.estop) db.state.estopLogged = false;
  const raised = await raiseAlerts(db, nowMs);
  await save({ history: db.history, state: db.state, events: db.events, cooldowns: db.cooldowns });
  return { ok: true, alertsRaised: raised };
}

export async function ingestEvent(raw) {
  const db = await loadAll();
  if (db.config.mode !== 'live') return { ok: false, error: 'demo mode' };
  const type = String(raw.type || 'note').slice(0, 40);
  if (type === 'agent_reply' && raw.taskId) {
    const task = db.tasks.find((t) => t.id === raw.taskId);
    const status = raw.status || statusFromReply(raw.reply);
    const text = typeof raw.reply === 'string' ? raw.reply : raw.reply?.text || raw.reply?.message || JSON.stringify(raw.reply || '');
    if (task && status) await setTaskStatus(db, task, status, String(text).slice(0, 300) || `Task ${status}`);
    else db.events = pushEvent(db.events, makeEvent('agent_reply', SEVERITY.info, String(text).slice(0, 200)));
  } else {
    const sev = ['info', 'warning', 'critical'].includes(raw.severity) ? raw.severity : SEVERITY.info;
    db.events = pushEvent(db.events, makeEvent(type, sev, String(raw.message || type).slice(0, 200), String(raw.detail || '').slice(0, 500)));
  }
  await save({ tasks: db.tasks, events: db.events });
  return { ok: true };
}

/** Robot asks for work. Returns the next queued task (one at a time) and any stop command. */
export async function pollWork() {
  const db = await loadAll();
  if (db.config.mode !== 'live') return { ok: true, cancel: false, tasks: [] };
  const cancel = Boolean(db.commands?.cancel);
  const busy = db.tasks.some((t) => ['sent', 'moving', 'arrived'].includes(t.status));
  const next = busy ? null : db.tasks.find((t) => t.status === 'queued');
  if (next) {
    db.tasks = updateTask(db.tasks, next.id, { status: 'sent' });
    db.events = pushEvent(db.events, makeEvent('task_sent', SEVERITY.info, `Sent to robot: ${taskRequestText(next)}`, '', { taskId: next.id, issueKey: next.issueKey, issueUrl: next.issueUrl }));
  }
  await save({ tasks: db.tasks, events: db.events, commands: { cancel: false } });
  return { ok: true, cancel, tasks: next ? [{ id: next.id, kind: next.kind, tray: next.tray, location: next.location, text: taskRequestText(next) }] : [] };
}

// ---------------- people side (UI + Rovo) ----------------

export async function getStatus() {
  const { db, nowMs } = await loadFresh();
  const st = robotStatus(db.state, db.config.mode, nowMs);
  const last = db.history[db.history.length - 1] || null;
  const open = db.tasks.filter((t) => !TASK_FINAL.includes(t.status));
  return {
    robot: db.config.robotName,
    mode: db.config.mode,
    online: st.online,
    status: st.label,
    lastUpdateSecondsAgo: st.ageSec,
    location: db.state?.location || null,
    trays: db.state?.trays || null,
    batteryPct: db.state?.battery ?? null,
    emergencyStop: Boolean(db.state?.estop),
    latestReading: last,
    openTasks: open.map((t) => ({ id: t.id, request: taskRequestText(t), status: t.status, jira: t.issueKey || null })),
    knownLocations: knownLocations(db),
    jiraProject: db.config.projectKey,
  };
}

export async function getTrends(minutes = 15) {
  const { db } = await loadFresh();
  const m = Math.max(5, Math.min(180, Number(minutes) || 15));
  const t = computeTrends(db.history, m);
  return { windowMinutes: m, ...t, summary: describeTrends(t), limits: (({ feverC, bayTempMaxC, bayHumidityMax }) => ({ feverC, bayTempMaxC, bayHumidityMax }))(limitsFor(db.config)) };
}

export async function getEvents(hours = 4) {
  const { db, nowMs } = await loadFresh();
  const h = Math.max(1, Math.min(48, Number(hours) || 4));
  const since = nowMs - h * 3600000;
  const list = db.events.filter((e) => Date.parse(e.ts) >= since).slice(-40).reverse();
  return { hours: h, count: list.length, events: list.map(({ ts, type, severity, title, issueKey }) => ({ ts, type, severity, title, jira: issueKey || null })) };
}

export async function getQueue() {
  const { db } = await loadFresh();
  return { tasks: db.tasks.slice(-20).reverse().map((t) => ({ id: t.id, request: taskRequestText(t), status: t.status, created: t.created, jira: t.issueKey || null, jiraUrl: t.issueUrl || null })) };
}

export async function dispatchDelivery({ location, tray, note, byUser = false, source }) {
  const { db, nowMs } = await loadFresh();
  const trayKey = normaliseTray(tray);
  if (!trayKey) return { ok: false, error: `Unknown tray "${tray}". Use medicine (MED) or food (FOOD).` };
  const loc = matchLocation(location, knownLocations(db));
  if (!loc) return { ok: false, error: `Unknown location "${location}". Known locations: ${knownLocations(db).join(', ')}.` };
  if (/^base$/i.test(loc)) return { ok: false, error: 'Deliveries go to a bed or station, not to base. Use "return to base" instead.' };
  const st = robotStatus(db.state, db.config.mode, nowMs);
  if (!st.online) return { ok: false, error: 'The robot is offline, so the delivery was not queued.' };
  if (db.state?.estop) return { ok: false, error: 'The emergency stop is active. Release it on the robot first.' };
  if (db.tasks.filter((t) => !TASK_FINAL.includes(t.status)).length >= 5) return { ok: false, error: 'Five deliveries are already waiting. Try again when the queue is shorter.' };

  const task = { id: newId(), kind: 'deliver', tray: trayKey, location: loc, note: note ? String(note).slice(0, 300) : '', status: 'queued', created: new Date(nowMs).toISOString(), source: source || 'ui' }; // no account IDs are stored
  const issue = await createIssue(db.config, {
    summary: `Robot delivery: ${TRAYS[trayKey]} to ${loc}`,
    description: (asUser) => `Delivery requested through ${source === 'rovo' ? 'the Rovo ward agent' : 'Zovtra Ward Ops'}.${asUser ? ' The Reporter is the staff member who asked for it.' : ''}\n\nTray: ${TRAYS[trayKey]}\nDestination: ${loc}${task.note ? `\nNote: ${task.note}` : ''}\n\nThe robot updates this ticket when it arrives and when the delivery is complete.`,
    labels: ['zovtra-robot', 'robot-delivery'],
  }, { asUser: byUser });
  if (issue) Object.assign(task, { issueKey: issue.key, issueUrl: issue.url, byUser: issue.byUser });
  db.tasks = trimTasks([...db.tasks, task]);
  db.events = pushEvent(db.events, makeEvent('task_queued', SEVERITY.info, `Queued: ${taskRequestText(task)}`, '', { taskId: task.id, issueKey: task.issueKey, issueUrl: task.issueUrl }));
  await save({ tasks: db.tasks, events: db.events });
  return { ok: true, task: { id: task.id, request: taskRequestText(task), status: task.status, jira: task.issueKey || null, jiraUrl: task.issueUrl || null, requesterRecorded: !!task.byUser } };
}

export async function stopRobot({ requestedBy } = {}) {
  const db = await loadAll();
  let n = 0;
  for (const t of db.tasks.filter((x) => !TASK_FINAL.includes(x.status))) {
    await setTaskStatus(db, t, 'cancelled', 'Cancelled: stop requested by a nurse');
    n++;
  }
  db.events = pushEvent(db.events, makeEvent('stop', SEVERITY.warning, 'Stop requested', ''));
  await save({ tasks: db.tasks, events: db.events, commands: { cancel: true } });
  return { ok: true, cancelledTasks: n, note: db.config.mode === 'live' ? 'The robot receives the stop on its next check-in (every few seconds).' : 'Demo robot stopped.' };
}

export async function shiftReport({ hours = 8 } = {}) {
  const { db, nowMs } = await loadFresh();
  const h = Math.max(1, Math.min(24, Number(hours) || 8));
  const rep = buildShiftReport({ history: db.history, events: db.events, tasks: db.tasks, robotName: db.config.robotName, hours: h, nowMs });
  const issue = await createIssue(db.config, { summary: rep.title, description: `${rep.text}\n\nGenerated by Zovtra Ward Ops.`, labels: ['zovtra-robot', 'shift-report'] });
  db.events = pushEvent(db.events, makeEvent('shift_report', SEVERITY.info, 'Shift report created', '', issue ? { issueKey: issue.key, issueUrl: issue.url } : {}));
  await save({ events: db.events });
  return { ...rep, jira: issue?.key || null, jiraUrl: issue?.url || null };
}

// ---------------- admin (UI) ----------------

export async function getDashboard() {
  const { db, nowMs } = await loadFresh();
  const st = robotStatus(db.state, db.config.mode, nowMs);
  return {
    config: db.config,
    status: st,
    state: db.state,
    trends: computeTrends(db.history, 15),
    history: db.history.slice(-180),
    events: db.events.slice(-25).reverse(),
    tasks: db.tasks.slice(-15).reverse().map((t) => ({ ...t, request: taskRequestText(t) })),
    locations: knownLocations(db).filter((l) => !/^base$/i.test(l)),
    limits: limitsFor(db.config),
  };
}

export async function setConfig(patch) {
  const db = await loadAll();
  const config = { ...db.config, ...patch };
  await save({ config });
  return config;
}

export async function resetData(mode) {
  const db = await loadAll();
  await clearData();
  await save({ config: { ...db.config, mode: mode || db.config.mode, demoStart: null } });
}

export async function checkStale() {
  const db = await loadAll();
  const nowMs = Date.now();
  if (db.config.mode === 'demo') {
    await loadFresh();
    return;
  }
  const st = robotStatus(db.state, 'live', nowMs);
  if (db.state && !st.online && !db.state.offlineLogged) {
    db.state.offlineLogged = true;
    db.events = pushEvent(db.events, makeEvent('offline', SEVERITY.warning, 'Robot went offline', `No data for ${st.ageSec} s`));
    await save({ state: db.state, events: db.events });
  } else if (db.state && st.online && db.state.offlineLogged) {
    db.state.offlineLogged = false;
    await save({ state: db.state });
  }
}
