// Demo robot: realistic ward readings and delivery progress so judges can test without hardware.
// Deterministic: the same minute always gives the same reading.

export const DEMO_LOCATIONS = ['Base', 'Bed 1', 'Bed 2', 'Bed 3', 'Nurse station'];

function noise(n) {
  // deterministic pseudo-random in [-1, 1]
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

const CYCLE = 240; // minutes

export function demoSampleAt(ms, startMs) {
  const m = Math.floor((ms - startMs) / 60000);
  const c = ((m % CYCLE) + CYCLE) % CYCLE;
  // patient temperature: normal with a fever episode in each cycle
  let body = 36.9 + 0.15 * Math.sin(m / 40) + 0.05 * noise(m);
  if (c >= 150 && c < 185) {
    const rise = Math.min(1, (c - 150) / 10) * (c < 175 ? 1 : Math.max(0, (185 - c) / 10));
    body += 1.5 * rise;
  }
  // medicine bay temperature: warm period mid-cycle (door left open / sun)
  let bay = 22.5 + 0.8 * Math.sin(m / 55) + 0.2 * noise(m + 7);
  if (c >= 60 && c < 82) bay += 3.8 * Math.min(1, (c - 60) / 4);
  const hum = 58 + 6 * Math.sin(m / 70) + 1.5 * noise(m + 13);
  // battery drains, charges at base every cycle
  const battery = c < 200 ? 96 - c * 0.38 : 20 + (c - 200) * 1.9;
  return {
    ts: new Date(startMs + m * 60000).toISOString(),
    bodyTemp: Math.round(body * 100) / 100,
    bayTemp: Math.round(bay * 100) / 100,
    bayHumidity: Math.round(hum * 10) / 10,
    battery: Math.round(Math.max(5, Math.min(100, battery))),
  };
}

/** Samples (one per minute) after lastTs up to now, at most `max`. */
export function demoSamplesBetween(lastIso, nowMs, startMs, max = 360) {
  const from = lastIso ? Date.parse(lastIso) + 60000 : nowMs - (max - 1) * 60000;
  const first = Math.max(from, nowMs - (max - 1) * 60000);
  const out = [];
  for (let t = Math.floor(first / 60000) * 60000; t <= nowMs; t += 60000) out.push(demoSampleAt(t, startMs));
  return out;
}

// Delivery progress timings in seconds after the task is created. At the bed the robot keeps the
// tray open until someone confirms collection (Collected button or Rovo), or COLLECT_TIMEOUT_S passes.
export const COLLECT_TIMEOUT_S = 6 * 60;
export const DEMO_STEPS = [
  { at: 5, status: 'sent', message: 'Robot accepted the request' },
  { at: 10, status: 'moving', message: 'Robot is driving to {loc}' },
  { at: 55, status: 'arrived', message: 'Arrived at {loc}, {tray} tray open. Waiting for collection' },
];
const CLOSE_AFTER_CONFIRM_S = 15;
const TRAY_WORD = { MED: 'medicine', FOOD: 'food' };

/**
 * Where a demo delivery is at the bed: trays open one at a time (medicine first), each waits for
 * Collected or COLLECT_TIMEOUT_S. Returns the tray waiting now, trays not collected, and when done.
 */
export function demoCollection(task, nowMs) {
  const trays = task.tray === 'BOTH' ? ['MED', 'FOOD'] : [task.tray];
  const times = task.collectedTimes || {};
  let t = Date.parse(task.created) + DEMO_STEPS[DEMO_STEPS.length - 1].at * 1000;
  const notCollected = [];
  for (const tray of trays) {
    const openAt = t;
    if (times[tray]) {
      t = Date.parse(times[tray]) + CLOSE_AFTER_CONFIRM_S * 1000;
      if (nowMs < t) return { waitingTray: null, notCollected, done: false };
      continue;
    }
    const deadline = openAt + COLLECT_TIMEOUT_S * 1000;
    if (nowMs < deadline) return { waitingTray: tray, notCollected, done: false };
    notCollected.push(tray);
    t = deadline + 5000;
    if (nowMs < t) return { waitingTray: null, notCollected, done: false };
  }
  return { waitingTray: null, notCollected, done: true };
}

/** Status steps a demo task has crossed by `nowMs`, after its current status. */
export function demoTaskProgress(task, nowMs) {
  const age = (nowMs - Date.parse(task.created)) / 1000;
  const order = ['queued', ...DEMO_STEPS.map((s) => s.status)];
  const cur = order.indexOf(task.status);
  const what = task.tray === 'BOTH' ? 'medicine and food' : TRAY_WORD[task.tray] || 'medicine';
  const fill = (m) => m.replace(/\{loc\}/g, task.location || 'base').replace('{tray}', task.tray === 'BOTH' ? 'medicine' : what);
  const out = DEMO_STEPS.filter((s) => age >= s.at && order.indexOf(s.status) > cur).map((s) => ({ status: s.status, message: fill(s.message) }));
  if (age < DEMO_STEPS[DEMO_STEPS.length - 1].at) return out;
  const c = demoCollection(task, nowMs);
  if (c.done && !c.notCollected.length) {
    out.push({ status: 'done', message: fill(`Collected. Trays closed, delivery of ${what} to {loc} complete. Returning to base`) });
  } else if (c.done) {
    const missed = c.notCollected.map((x) => TRAY_WORD[x]).join(' and ');
    out.push({ status: 'failed', message: fill(`Not collected within 6 minutes: the ${missed}. Tray closed and the robot returned to base with it. Please follow up`) });
  }
  return out;
}
