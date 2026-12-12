import * as core from '../src/lib/core';
import * as demo from '../src/lib/demo';
import * as idx from '../src/index';
import * as svc from '../src/lib/service';
import { __reset, __mem, __io, kvs } from './mocks/kvs';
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
    ['rejected', 'I did not run it: safety check failed, step 4 would drive with the MED tray open.', 'failed'],
    ['waiting', 'Waiting at Bed 1 for the MED tray to be collected (up to 6 min).', 'arrived'],
    ['collected', 'Collected. Closing the MED tray in 3 seconds.', null],
    ['not_collected', 'Not collected within 6 minutes. Closing the MED tray and returning to base.', null],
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
  const early = await idx.actionCollected({ location: 'Bed 1' }, { principal: { accountId: 'u1' } });
  check('collected refused before arrival', !early.ok && /not reached/.test(early.error), JSON.stringify(early));
  fakeNow += 70 * 1000;
  q = await idx.actionQueue();
  check('demo waits at bed for collection', q.tasks[0].status === 'arrived', q.tasks[0].status);
  fakeNow += 3 * 60000;
  q = await idx.actionQueue();
  check('still waiting after 3 min', q.tasks[0].status === 'arrived', q.tasks[0].status);
  const before = calls.length;
  const col = await idx.actionCollected({ location: 'bed 1' }, { principal: { accountId: 'u1' } });
  check('rovo confirms collection', col.ok && col.task.location === 'Bed 1', JSON.stringify(col));
  const colComment = calls.slice(before).find((c) => /\/comment$/.test(c.path));
  check('collection comment as the user', colComment && colComment.as === 'user' && /Collection of the medicine confirmed at Bed 1/.test(JSON.stringify(colComment.body)));
  const again = await idx.actionCollected({}, {});
  check('nothing left to confirm', !again.ok);
  fakeNow += 20 * 1000;
  q = await idx.actionQueue();
  check('demo done after collection', q.tasks[0].status === 'done', q.tasks[0].status);
  check('jira commented', calls.some((c) => c.method === 'POST' && /\/comment$/.test(c.path)));
  check('jira transitioned', calls.some((c) => c.method === 'POST' && /\/transitions$/.test(c.path) && c.body.transition.id === '31'));

  const st = await idx.actionStatus();
  check('status has known locations', st.knownLocations.includes('Bed 1') && st.openTasks.length === 0);
  const tr = await idx.actionTrends({ minutes: 60 });
  check('trends 60', tr.windowMinutes === 60 && tr.bodyTemp && tr.summary.includes('Medicine bay'));

  // nobody confirms: after 6 minutes at the bed the delivery is "not collected" and the ticket stays open
  const nc = await svc.dispatchDelivery({ location: 'Bed 2', tray: 'FOOD' });
  fakeNow += 60 * 1000;
  check('second delivery waiting', (await svc.getQueue()).tasks.find((t) => t.id === nc.task.id).status === 'arrived');
  const transBefore = calls.filter((c) => /\/transitions$/.test(c.path)).length;
  fakeNow += 6 * 60000 + 5000;
  const ncTask = (await svc.getQueue()).tasks.find((t) => t.id === nc.task.id);
  check('not collected after 6 min', ncTask.status === 'failed', ncTask.status);
  check('not collected keeps ticket open', calls.filter((c) => /\/transitions$/.test(c.path)).length === transBefore);
  check('not collected commented', calls.some((c) => /comment$/.test(c.path) && /Not collected within 6 minutes/.test(JSON.stringify(c.body))));


  // run the demo clock into the fever window and check an alert work item
  calls.length = 0;
  fakeNow += 40 * 60000;
  const ev = await idx.actionEvents({ hours: 6 });
  check('fever alert event', ev.events.some((e) => e.type === 'alert_fever' && e.jira), JSON.stringify(ev.events.map((e) => e.type)));
  check('alert issue created', calls.some((c) => c.method === 'POST' && c.path === '/rest/api/3/issue' && /\[Robot alert\] Patient temperature/.test(c.body.fields.summary)));

  const rep = await idx.actionShiftReport({ hours: 8 });
  check('shift report', rep.jira && /Deliveries: 2 requested, 1 completed/.test(rep.text), rep.text);

  // medicine AND food in one trip: medicine first, each tray confirmed on its own
  check('tray words for both', core.normaliseTray('medicine and food') === 'BOTH' && core.normaliseTray('both') === 'BOTH' && core.normaliseTray('Food & medicine') === 'BOTH');
  const both = await idx.actionDispatch({ location: 'Bed 1', tray: 'both' }, { principal: { accountId: 'u1' } });
  check('both dispatched', both.ok && /medicine and food to Bed 1/.test(both.task.request), JSON.stringify(both));
  fakeNow += 60 * 1000;
  let bt = (await svc.getQueue()).tasks.find((t) => t.id === both.task.id);
  let dash = await svc.getDashboard();
  const dt = () => dash.tasks.find((t) => t.id === both.task.id);
  check('both: medicine tray first', bt.status === 'arrived' && dt().waitingTray === 'MED' && dash.state.trays.MED === 'open' && dash.state.trays.FOOD === 'closed', JSON.stringify(dt()));
  const c1 = await idx.actionCollected({ location: 'Bed 1' }, { principal: { accountId: 'u1' } });
  check('both: medicine collected, food next', c1.ok && /opens the food tray/.test(c1.note), JSON.stringify(c1));
  fakeNow += 5 * 1000;
  const mid = await idx.actionCollected({ location: 'Bed 1' }, {});
  check('both: no confirm while trays swap', !mid.ok && /no tray is open/.test(mid.error), JSON.stringify(mid));
  fakeNow += 15 * 1000;
  dash = await svc.getDashboard();
  check('both: food tray open second', dt().status === 'arrived' && dt().waitingTray === 'FOOD', JSON.stringify(dt()));
  const c2 = await idx.actionCollected({ location: 'Bed 1' }, {});
  check('both: food collected, returns', c2.ok && /returns to base/.test(c2.note));
  fakeNow += 20 * 1000;
  bt = (await svc.getQueue()).tasks.find((t) => t.id === both.task.id);
  check('both: done after two confirmations', bt.status === 'done', bt.status);

  const both2 = await svc.dispatchDelivery({ location: 'Bed 2', tray: 'BOTH' });
  fakeNow += 60 * 1000;
  await svc.confirmCollected({ location: 'Bed 2' });
  fakeNow += 20 * 1000 + 6 * 60000 + 10000;
  const b2 = (await svc.getQueue()).tasks.find((t) => t.id === both2.task.id);
  check('both: food not collected -> failed', b2.status === 'failed', b2.status);
  check('both: says which tray was missed', calls.some((c) => /comment$/.test(c.path) && /Not collected within 6 minutes: the food/.test(JSON.stringify(c.body))));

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
  check('agent waiting stays arrived', (await say('waiting', 'Waiting at Bed2 for the FOOD tray to be collected')) === 'arrived');
  const pBefore = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  check('no collected flag before confirm', pBefore.collected === null);
  const liveCol = await idx.handler.collected({ payload: { location: 'Bed2' }, context: { accountId: 'u9' } });
  check('dashboard Collected button', liveCol.ok, JSON.stringify(liveCol));
  const pAfter = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  const pAgain = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  check('poll carries collected for the robot', pAfter.collected?.id === tid && pAfter.collected.trays.join() === 'FOOD' && pAgain.collected?.id === tid, JSON.stringify(pAfter));
  check('agent collected no change', (await say('collected', 'Collected. Closing the FOOD tray in 3 seconds.')) === 'arrived');
  check('agent going home stays arrived', (await say('running', 'Step 4/4: go to Base')) === 'arrived');
  check('live task done', (await say('done', 'Task complete.')) === 'done');

  // live: medicine and food, food not collected -> failed when the robot is back
  const lb = await svc.dispatchDelivery({ location: 'Bed 1', tray: 'BOTH' });
  const lp = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  check('live both instruction', lp.tasks[0].tray === 'BOTH', JSON.stringify(lp));
  const say2 = async (state, text, tray) => {
    await idx.robotApi(req({ type: 'event', data: { type: 'agent_reply', taskId: lb.task.id, status: null, reply: { state, text, tray } } }, tok));
    return (await svc.getQueue()).tasks.find((t) => t.id === lb.task.id);
  };
  await say2('running', 'Step 1/8: going to Bed 1');
  await say2('running', 'Step 2/8: open MED tray');
  let lt = await say2('waiting', 'Waiting at Bed 1 for the MED tray to be collected (up to 6 min).', 'MED');
  check('live both waiting MED', lt.status === 'arrived');
  const lc = await svc.confirmCollected({ location: 'Bed 1' });
  const lpc = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  check('live both forwards MED', lc.ok && lpc.collected?.trays.join() === 'MED', JSON.stringify(lpc));
  await say2('collected', 'Collected. Closing the MED tray in 3 seconds.', 'MED');
  await say2('running', 'Step 5/8: open FOOD tray');
  lt = await say2('waiting', 'Waiting at Bed 1 for the FOOD tray to be collected (up to 6 min).', 'FOOD');
  const dashL = await svc.getDashboard();
  check('live both shows FOOD waiting', dashL.tasks.find((t) => t.id === lb.task.id).waitingTray === 'FOOD');
  lt = await say2('not_collected', 'Not collected within 6 minutes. Closing the FOOD tray in 3 seconds and returning to base.', 'FOOD');
  check('live not_collected keeps going', lt.status === 'arrived' && lt.notCollected.join() === 'food', JSON.stringify(lt));
  lt = await say2('done', 'Task complete.');
  check('live both ends failed: food missed', lt.status === 'failed', lt.status);

  // A delivery left "moving" (robot or bridge switched off) must not block the queue forever
  const stuck = await svc.dispatchDelivery({ location: 'Bed 1', tray: 'MED' });
  await idx.robotApi(req({ type: 'poll' }, tok));
  await idx.robotApi(req({ type: 'event', data: { type: 'agent_reply', taskId: stuck.task.id, reply: { state: 'running', text: 'Step 1/3: go to Bed 1' } } }, tok));
  fakeNow += 21 * 60000;
  await idx.robotApi(req({ type: 'telemetry', data: { bodyTemp: 36.6 } }, tok));
  const fresh = await svc.dispatchDelivery({ location: 'Bed2', tray: 'FOOD' });
  const pStuck = JSON.parse((await idx.robotApi(req({ type: 'poll' }, tok))).body);
  const qStuck = (await svc.getQueue()).tasks;
  check('stuck delivery failed after 20 min', qStuck.find((t) => t.id === stuck.task.id).status === 'failed');
  check('next delivery sent after stuck one', pStuck.tasks.length === 1 && pStuck.tasks[0].id === fresh.task.id, JSON.stringify(pStuck));
  await idx.robotApi(req({ type: 'event', data: { type: 'bridge_started' } }, tok));
  const qRestart = (await svc.getQueue()).tasks;
  check('bridge restart closes in-flight delivery', qRestart.find((t) => t.id === fresh.task.id).status === 'failed');
  check('restart reason commented in Jira', calls.some((c) => /comment$/.test(c.path) && /bridge restarted/.test(JSON.stringify(c.body))));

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
  const robotMade = calls.filter((c) => c.method === 'POST' && /comment|transitions/.test(c.path) && !/Collection (of the \w+ )?confirmed/.test(JSON.stringify(c.body)));
  check('robot updates always as app', robotMade.length > 0 && robotMade.every((c) => c.as === 'app'));
  // Usage: an idle robot check-in must not read the sensor history or write anything
  const io = () => { const r = { reads: [...__io.reads], writes: [...__io.writes] }; __io.reads.length = 0; __io.writes.length = 0; return r; };
  await svc.stopRobot({});
  await idx.robotApi(req({ type: 'poll' }, tok));
  io();
  await idx.robotApi(req({ type: 'poll' }, tok));
  const idle = io();
  check('idle poll reads only small items', idle.reads.every((k) => ['config', 'tasks', 'commands'].includes(k)), idle.reads.join());
  check('idle poll writes nothing', idle.writes.length === 0, idle.writes.join());
  await idx.tick();
  const t1 = io();
  check('live tick reads no history', !t1.reads.includes('history') && !t1.reads.includes('tasks'), t1.reads.join());
  await svc.resetData('demo');
  io();
  await idx.tick();
  const t2 = io();
  check('demo tick does no work when nobody looks', t2.writes.length === 0 && t2.reads.join() === 'config,state', JSON.stringify(t2));
  await idx.handler.getDashboard({ context: {} });
  const d1 = io();
  check('dashboard in demo catches up on open', d1.reads.includes('history') && d1.writes.includes('history'));
  await idx.actionQueue();
  const q1 = io();
  check('queue read in demo stays the same', q1.reads.includes('tasks'));
  const size = JSON.stringify([...__mem.values()]).length;
  check('storage small', size < 200000, size);
}

Date.now = realNow;
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
