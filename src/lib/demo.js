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

// Delivery progress timings in seconds after the task is created.
export const DEMO_STEPS = [
  { at: 5, status: 'sent', message: 'Robot accepted the request' },
  { at: 10, status: 'moving', message: 'Robot is driving to {loc}' },
  { at: 55, status: 'arrived', message: 'Arrived at {loc}, {tray} tray open' },
  { at: 85, status: 'done', message: 'Tray closed, delivery to {loc} complete. Returning to base' },
];

/** Which status a demo task should have now, and the step messages crossed since `fromStatus`. */
export function demoTaskProgress(task, nowMs) {
  const age = (nowMs - Date.parse(task.created)) / 1000;
  const order = ['queued', ...DEMO_STEPS.map((s) => s.status)];
  const cur = order.indexOf(task.status);
  const crossed = DEMO_STEPS.filter((s) => age >= s.at && order.indexOf(s.status) > cur);
  return crossed.map((s) => ({
    status: s.status,
    message: s.message.replace(/\{loc\}/g, task.location || 'base').replace('{tray}', task.tray === 'FOOD' ? 'food' : 'medicine'),
  }));
}
