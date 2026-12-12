import Resolver from '@forge/resolver';
import { webTrigger } from '@forge/api';
import { randomBytes } from 'crypto';
import * as svc from './lib/service';
import { tokenMatches } from './lib/core';
import { getRobotToken, setRobotToken } from './lib/store';
import { resolveProject, cleanSiteUrl, fetchSiteUrl } from './lib/jira';

// ---------------- web trigger: the robot talks to Jira here ----------------

const reply = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': ['application/json'] },
  body: JSON.stringify(body),
});

const header = (req, name) => {
  const h = req.headers || {};
  const v = h[name] || h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

export async function robotApi(req) {
  try {
    const expected = await getRobotToken();
    if (!tokenMatches(header(req, 'x-zovtra-token'), expected)) return reply(401, { ok: false, error: 'bad token' });
    let body;
    try {
      body = JSON.parse(req.body || '{}');
    } catch {
      return reply(400, { ok: false, error: 'body must be JSON' });
    }
    switch (body.type) {
      case 'telemetry':
        return reply(200, await svc.ingestTelemetry(body.data || {}));
      case 'event':
        return reply(200, await svc.ingestEvent(body.data || {}));
      case 'poll':
        return reply(200, await svc.pollWork());
      case 'ping':
        return reply(200, { ok: true, pong: new Date(Date.now()).toISOString(), ...(await svc.diagnostics()) });
      default:
        return reply(400, { ok: false, error: 'type must be telemetry, event, poll or ping' });
    }
  } catch (e) {
    console.error('robotApi error', e);
    return reply(500, { ok: false, error: 'server error' });
  }
}

// ---------------- scheduled trigger ----------------

export async function tick() {
  await svc.checkStale();
}

// ---------------- Rovo actions (also exposed as MCP tools) ----------------

const who = (payload, context) => payload?.context?.accountId || context?.principal?.accountId || null;

export async function actionStatus() {
  return svc.getStatus();
}

export async function actionTrends(payload) {
  return svc.getTrends(payload?.minutes);
}

export async function actionEvents(payload) {
  return svc.getEvents(payload?.hours);
}

export async function actionQueue() {
  return svc.getQueue();
}

export async function actionDispatch(payload, context) {
  return svc.dispatchDelivery({ location: payload?.location, tray: payload?.tray, note: payload?.note, byUser: !!who(payload, context), source: 'rovo' });
}

export async function actionCollected(payload, context) {
  return svc.confirmCollected({ location: payload?.location, byUser: !!who(payload, context) });
}

export async function actionStop(payload, context) {
  return svc.stopRobot({ requestedBy: who(payload, context) });
}

export async function actionShiftReport(payload) {
  return svc.shiftReport({ hours: payload?.hours });
}

// ---------------- UI resolver ----------------

const resolver = new Resolver();

resolver.define('getDashboard', async ({ payload, context }) => {
  const dash = await svc.getDashboard();
  // Remember the browsable site address (needed for Jira links from triggers too).
  if (!dash.config.siteUrl) {
    const siteUrl = cleanSiteUrl(context?.siteUrl) || cleanSiteUrl(payload?.siteUrl) || (await fetchSiteUrl());
    if (siteUrl) dash.config = await svc.setConfig({ siteUrl });
  }
  return dash;
});

resolver.define('dispatch', async ({ payload, context }) =>
  svc.dispatchDelivery({ location: payload.location, tray: payload.tray, note: payload.note, byUser: !!context?.accountId, source: 'ui' }));

resolver.define('stop', async ({ context }) => svc.stopRobot({ requestedBy: context.accountId }));

resolver.define('shiftReport', async () => svc.shiftReport({ hours: 8 }));

resolver.define('useThisProject', async ({ context }) => {
  const key = context?.extension?.project?.key;
  if (!key) return { ok: false, error: 'Open this page from inside a Jira project.' };
  const p = await resolveProject(key);
  const siteUrl = cleanSiteUrl(context?.siteUrl) || (await fetchSiteUrl());
  const config = await svc.setConfig({ projectKey: p.projectKey, issueTypeId: p.issueTypeId, issueTypeName: p.issueTypeName, projectName: p.projectName, ...(siteUrl ? { siteUrl } : {}) });
  return { ok: true, config };
});

resolver.define('setMode', async ({ payload }) => {
  const mode = payload.mode === 'live' ? 'live' : 'demo';
  await svc.resetData(mode);
  return { ok: true, mode };
});

resolver.define('collected', async ({ payload, context }) => svc.confirmCollected({ location: payload?.location, byUser: !!context?.accountId }));

resolver.define('setBayLimit', async ({ payload }) => {
  const t = Number(payload?.bayTempMaxC);
  if (![25, 30].includes(t)) return { ok: false, error: 'Choose 25 or 30 °C.' };
  const config = await svc.setConfig({ bayTempMaxC: t });
  return { ok: true, config };
});

resolver.define('resetDemo', async () => {
  await svc.resetData('demo');
  return { ok: true };
});

resolver.define('getConnection', async () => {
  let token = await getRobotToken();
  if (!token) {
    token = randomBytes(24).toString('hex');
    await setRobotToken(token);
  }
  const url = await webTrigger.getUrl('robot-api');
  return { url, token };
});

resolver.define('rotateToken', async () => {
  const token = randomBytes(24).toString('hex');
  await setRobotToken(token);
  return { token };
});

export const handler = resolver.getDefinitions();
