import * as core from '../src/lib/core';
import * as demo from '../src/lib/demo';
import * as idx from '../src/index';
import * as svc from '../src/lib/service';
import { __reset, __mem, kvs } from './mocks/kvs';
import { calls, userAuth } from './mocks/api';

let pass = 0, fail = 0;
const check = (name, cond, info = '') => {
  if (cond) pass++;
  else { fail++; console.log(`FAIL ${name} ${info}`); }
};

let fakeNow = Date.parse('2026-12-10T10:00:00Z');
const realNow = Date.now;
Date.now = () => fakeNow;
const at = (min) => new Date(fakeNow + min * 60000).toISOString();

// ---------- core ----------
{
  const H = (vals) => vals.map((b, i) => core.normaliseSample({ ts: at(i - vals.length), bodyTemp: b, bayTemp: 22, bayHumidity: 50, battery: 80 }, fakeNow));
  check('fever 3 in a row', core.detectAlerts(H([37, 38.1, 38.2, 38.4])).some((a) => a.type === 'fever'));
  check('no fever 2 high', !core.detectAlerts(H([37, 37.5, 38.2, 38.4])).some((a) => a.type === 'fever'));
  check('empty sensor ignored', core.normaliseSample({ bodyTemp: 29 }, fakeNow).bodyTemp === null);
  check('fever skips absent readings', core.detectAlerts(H([38.2, 29, 38.3, 29, 38.5])).some((a) => a.type === 'fever'));

  const bay = Array.from({ length: 12 }, (_, i) => core.normaliseSample({ ts: at(i - 12), bayTemp: 26.2, bayHumidity: 50, battery: 80 }, fakeNow));
  check('medbay hot 11 min', core.detectAlerts(bay).some((a) => a.type === 'medbay'));
  check('medbay short spike no alert', !core.detectAlerts(bay.slice(-4)).some((a) => a.type === 'medbay'));
  const mixed = bay.map((s, i) => ({ ...s, bayTemp: i === 5 ? 24 : 26.2 }));
  const warm = Array.from({ length: 12 }, (_, i) => ({ ts: new Date(Date.parse('2026-12-10T10:00:00Z') + i * 60000).toISOString(), bayTemp: 29, bayHumidity: 65 }));
  check('29 C alerts at 25 limit', core.detectAlerts(warm).some((a) => a.type === 'medbay'));
  check('29 C ok at 30 limit', !core.detectAlerts(warm, {}, core.limitsFor({ bayTempMaxC: 30 })).some((a) => a.type === 'medbay'));
  check('limitsFor ignores bad value', core.limitsFor({ bayTempMaxC: 99 }).bayTempMaxC === 25);
  check('medbay dip breaks breach', !core.detectAlerts(mixed).some((a) => a.type === 'medbay'));

  const a = [{ type: 'fever' }];
  const r1 = core.applyCooldown(a, {}, fakeNow);
  const r2 = core.applyCooldown(a, r1.cooldowns, fakeNow + 10 * 60000);
  const r3 = core.applyCooldown(a, r1.cooldowns, fakeNow + 31 * 60000);
  check('cooldown fires first', r1.fire.length === 1);
  check('cooldown blocks repeat', r2.fire.length === 0);
  check('cooldown expires', r3.fire.length === 1);

  const flat = Array.from({ length: 20 }, (_, i) => ({ ts: at(i - 20), bodyTemp: 37 + (i === 19 ? 0.04 : 0), bayTemp: 22, bayHumidity: 50, battery: 90 - i }));
  const t = core.computeTrends(flat, 15);
  check('tiny change shown as stable', t.bodyTemp.word === 'stable', JSON.stringify(t.bodyTemp));
  check('battery falling', t.battery.word === 'falling');
  check('describe mentions patient', core.describeTrends(t).includes('Patient temperature: 37'));

  check('match bed2', core.matchLocation('bed 2', ['Bed 1', 'Bed2']) === 'Bed2');
  check('match none', core.matchLocation('ICU', ['Bed 1']) === null);
  check('tray med', core.normaliseTray('medicine') === 'MED' && core.normaliseTray('meal') === 'FOOD' && core.normaliseTray('x') === null);
  check('reply done', core.statusFromReply({ state: 'done', text: 'Delivery complete' }) === 'done');
  check('reply failed', core.statusFromReply('Error: path blocked') === 'failed');
  check('reply cancel', core.statusFromReply('Stopped by nurse') === 'cancelled');
  check('reply arrived', core.statusFromReply('Arrived at Bed 1') === 'arrived');
  // Real Ward Agent messages (ward_agent.py say() calls)
  const agentCases = [
    ['alert', 'Patient temperature 38.4 C', null],
    ['cancelling', 'Cancel received.', null],
    ['busy', 'I am busy with a task. Say "stop" to cancel it first.', 'failed'],
    ['thinking', 'Thinking about: "Take the medicine to Bed 1"', null],
    ['cancelled', 'Task cancelled before it started.', 'cancelled'],
    ['error', 'AI service problem (timeout). The robot is unaffected.', 'failed'],
    ['answered', 'Bed 1 is a known location.', 'failed'],
    ['planned', 'I will take the medicine to Bed 1, open the tray, then return to base.', null],
    ['running', 'Step 1/4: go to Bed 1', 'moving'],
    ['running', 'Step 2/4: open the medicine tray', 'arrived'],
    ['running', 'Step 4/4: go to Base', null],
    ['failed', 'Stopped at step 1: navigation aborted. Trays closed.', 'failed'],
    ['done', 'Task complete.', 'done'],
  ];
  for (const [state, text, want] of agentCases) {
    check(`agent ${state}: ${text.slice(0, 20)}`, core.statusFromReply({ state, text }) === want, String(core.statusFromReply({ state, text })));
  }
  check('token', core.tokenMatches('abc', 'abc') && !core.tokenMatches('abd', 'abc') && !core.tokenMatches('abc', undefined));
  const doc = core.adf('a\nb\n\nc');
  check('adf paragraphs', doc.content.length === 2 && doc.content[0].content.some((n) => n.type === 'hardBreak'));
}

// ---------- demo ----------
{
  const start = fakeNow - 300 * 60000;
  const s = demo.demoSamplesBetween(null, fakeNow, start, 360);
  check('demo 1 per minute', s.length >= 299 && s.length <= 360, s.length);
  check('demo has fever', s.some((x) => x.bodyTemp >= 38.2));
  check('demo has hot bay', s.some((x) => x.bayTemp > 25.5));
  check('demo normal temps', s.filter((x) => x.bodyTemp < 37.5).length > s.length * 0.7);
  check('demo deterministic', JSON.stringify(demo.demoSampleAt(fakeNow, start)) === JSON.stringify(demo.demoSampleAt(fakeNow, start)));
  const task = { status: 'queued', created: new Date(fakeNow - 60000).toISOString(), location: 'Bed 1', tray: 'MED' };
  const prog = demo.demoTaskProgress(task, fakeNow);
  check('demo progress to arrived', prog.map((p) => p.status).join(',') === 'sent,moving,arrived', prog.map((p) => p.status).join(','));
}

// ---------- service: demo mode end to end ----------
{
  __reset();
  calls.length = 0;
  const d1 = await svc.getDashboard();
  check('demo seeds history', d1.history.length > 100, d1.history.length);
  check('demo status online', d1.status.online && d1.config.mode === 'demo');
  check('no jira calls before setup', calls.filter((c) => c.method === 'POST').length === 0);

  const setup = await idx.handler.useThisProject({ context: { extension: { project: { key: 'WARD' } } } });
  check('setup project', setup.ok && setup.config.issueTypeId === '2', JSON.stringify(setup));

  const bad = await svc.dispatchDelivery({ location: 'ICU', tray: 'MED' });
  check('dispatch rejects unknown place', !bad.ok && /Known locations/.test(bad.error));
  const badTray = await svc.dispatchDelivery({ location: 'Bed 1', tray: 'water' });
  check('dispatch rejects tray', !badTray.ok);
  const ok = await idx.actionDispatch({ location: 'bed 1', tray: 'medicine', note: '2 tablets' }, { principal: { accountId: 'u1' } });
  const dashSite = await idx.handler.getDashboard({ context: {} });
  check('site url saved (not api.atlassian.com)', dashSite.config.siteUrl === 'https://zovtra.atlassian.net', dashSite.config.siteUrl);
  check('dispatch ok with jira', ok.ok && /^WARD-\d+$/.test(ok.task.jira) && ok.task.jiraUrl.startsWith('https://zovtra.atlassian.net/browse/'), JSON.stringify(ok));
  const issueCall = calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue');
  check('rovo delivery created as the user', issueCall.as === 'user' && ok.task.requesterRecorded === true, JSON.stringify({ as: issueCall.as, ok }));
  check('description names reporter', JSON.stringify(issueCall.body.fields.description).includes('The Reporter is the staff member'));
  check('issue has labels and summary', issueCall.body.fields.labels.includes('robot-delivery') && /medicine to Bed 1/.test(issueCall.body.fields.summary));

  fakeNow += 30 * 1000;
  let q = await idx.actionQueue();
  check('demo moving at 30s', q.tasks[0].status === 'moving', q.tasks[0].status);
  fakeNow += 70 * 1000;
  q = await idx.actionQueue();
  check('demo done at 100s', q.tasks[0].status === 'done', q.tasks[0].status);
  check('jira commented', calls.some((c) => c.method === 'POST' && /\/comment$/.test(c.path)));
  check('jira transitioned', calls.some((c) => c.method === 'POST' && /\/transitions$/.test(c.path) && c.body.transition.id === '31'));

  const st = await idx.actionStatus();
  check('status has known locations', st.knownLocations.includes('Bed 1') && st.openTasks.length === 0);
  const tr = await idx.actionTrends({ minutes: 60 });
  check('trends 60', tr.windowMinutes === 60 && tr.bodyTemp && tr.summary.includes('Medicine bay'));

  // run the demo clock into the fever window and check an alert work item
  calls.length = 0;
  fakeNow += 40 * 60000;
  const ev = await idx.actionEvents({ hours: 6 });
  check('fever alert event', ev.events.some((e) => e.type === 'alert_fever' && e.jira), JSON.stringify(ev.events.map((e) => e.type)));
  check('alert issue created', calls.some((c) => c.method === 'POST' && c.path === '/rest/api/3/issue' && /\[Robot alert\] Patient temperature/.test(c.body.fields.summary)));

  const rep = await idx.actionShiftReport({ hours: 8 });
  check('shift report', rep.jira && /Deliveries: 1 requested, 1 completed/.test(rep.text), rep.text);

  const stop = await idx.actionStop({}, {});
  check('stop ok', stop.ok);
}

// ---------- service: live robot through the web trigger ----------
{
  __reset();
  calls.length = 0;
  await idx.handler.useThisProject({ context: { extension: { project: { key: 'WARD' } } } });
  await idx.handler.setMode({ payload: { mode: 'live' } });
  const req = (body, token) => ({ headers: { 'x-zovtra-token': [token] }, body: JSON.stringify(body) });

  const noTok = await idx.robotApi(req({ type: 'ping' }, 'x'));
  check('401 before token', noTok.statusCode === 401);
  const conn = await idx.handler.getConnection({});
  check('connection has url and token', conn.url.startsWith('https://') && conn.token.length === 48);
  const tok = conn.token;
  check('401 wrong token', (await idx.robotApi(req({ type: 'ping' }, tok.replace(/.$/, 'x')))).statusCode === 401);
  check('ping ok', (await idx.robotApi(req({ type: 'ping' }, tok))).statusCode === 200);
  check('400 bad type', (await idx.robotApi(req({ type: 'nope' }, tok))).statusCode === 400);

  const offline = await svc.dispatchDelivery({ location: 'Bed 1', tray: 'MED' });
  check('offline blocks dispatch', !offline.ok && /offline/.test(offline.error));

  for (const [i, b] of [37.2, 38.3, 38.4, 38.6].entries()) {
    fakeNow += 60000;
    const r = await idx.robotApi(req({ type: 'telemetry', data: { bodyTemp: b, bayTemp: 22.1, bayHumidity: 55, battery: 76, location: 'Base', activity: 'Idle', trays: { MED: 'closed', FOOD: 'closed' }, locations: ['base', 'Bed 1', 'Bed2'] } }, tok));
    check(`telemetry ${i}`, r.statusCode === 200);
  }
  const evs = await svc.getEvents(1);
  check('live fever alert', evs.events.some((e) => e.type === 'alert_fever' && e.jira));

  const d = await svc.dispatchDelivery({ location: 'bed2', tray: 'FOOD', requestedBy: 'u2' });
  check('live dispatch uses robot locations', d.ok && /food to Bed2/.test(d.task.request), JSON.stringify(d));
  const poll = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  check('poll returns task text', poll.tasks.length === 1 && poll.tasks[0].text === 'Take the food to Bed2', JSON.stringify(poll));
  const poll2 = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  check('poll one at a time', poll2.tasks.length === 0);

  // The real Ward Agent's message sequence for one delivery
  const tid = poll.tasks[0].id;
  const say = async (state, text) => {
    await idx.robotApi(req({ type: 'event', data: { type: 'agent_reply', taskId: tid, status: null, reply: { state, text } } }, tok));
    return (await svc.getQueue()).tasks.find((t) => t.id === tid).status;
  };
  check('agent thinking keeps sent', (await say('thinking', 'Thinking about: "Take the food to Bed2"')) === 'sent');
  check('agent planned keeps sent', (await say('planned', 'Going to Bed2 with food, then back to base.')) === 'sent');
  check('agent step go -> moving', (await say('running', 'Step 1/4: go to Bed2')) === 'moving');
  check('agent alert ignored', (await say('alert', 'Medicine bay 26 C')) === 'moving');
  check('agent step open -> arrived', (await say('running', 'Step 2/4: open the food tray')) === 'arrived');
  check('agent going home stays arrived', (await say('running', 'Step 4/4: go to Base')) === 'arrived');
  check('live task done', (await say('done', 'Task complete.')) === 'done');

  fakeNow += 60000;
  await idx.robotApi(req({ type: 'telemetry', data: { bodyTemp: 37, estop: true } }, tok));
  check('estop issue', calls.some((c) => c.method === 'POST' && c.path === '/rest/api/3/issue' && /Emergency stop/.test(c.body.fields.summary)));
  const blocked = await svc.dispatchDelivery({ location: 'Bed 1', tray: 'MED' });
  check('estop blocks dispatch', !blocked.ok && /emergency stop/i.test(blocked.error));

  await svc.stopRobot({});
  const p3 = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  check('stop reaches robot once', p3.cancel === true);
  const p4 = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  check('stop cleared after poll', p4.cancel === false);

  fakeNow += 5 * 60000;
  await idx.tick();
  const off = await svc.getEvents(1);
  check('offline event', off.events.some((e) => e.type === 'offline'));

  const lim = await idx.handler.setBayLimit({ payload: { bayTempMaxC: 30 } });
  const badLim = await idx.handler.setBayLimit({ payload: { bayTempMaxC: 40 } });
  const dashLim = await idx.handler.getDashboard({ context: {} });
  check('bay limit setting', lim.ok && !badLim.ok && dashLim.limits.bayTempMaxC === 30 && (await svc.getTrends(15)).limits.bayTempMaxC === 30);
  const stored = JSON.stringify([...__mem.values()]);
  check('no account IDs stored', !stored.includes('"u2"') && !stored.includes('"u1"'));
  await svc.resetData('demo');
  for (const mode of ['throw', 'forbidden']) {
    userAuth.mode = mode;
    const before = calls.length;
    const fb = await svc.dispatchDelivery({ location: 'Bed 2', tray: 'FOOD', byUser: true });
    const created = calls.slice(before).filter((c) => c.method === 'POST' && c.path === '/rest/api/3/issue');
    const last = created[created.length - 1];
    check(`falls back to app when user ${mode}`, fb.ok && fb.task.jira && last.as === 'app' && fb.task.requesterRecorded === false && !JSON.stringify(last.body.fields.description).includes('Reporter is'), JSON.stringify(fb));
  }
  userAuth.mode = 'ok';
  const robotMade = calls.filter((c) => c.method === 'POST' && /comment|transitions/.test(c.path));
  check('robot updates always as app', robotMade.length > 0 && robotMade.every((c) => c.as === 'app'));
  const size = JSON.stringify([...__mem.values()]).length;
  check('storage small', size < 200000, size);
}

Date.now = realNow;
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
