// Jira REST calls made as the app (web triggers and scheduled triggers have no user).
import api, { route } from '@forge/api';
import { adf } from './core';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function call(method, path, body, asUser = false) {
  const client = asUser ? api.asUser() : api.asApp();
  const res = await client.requestJira(path, {
    method,
    headers: JSON_HEADERS,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

/** Find the project and a usable non-subtask issue type (Task preferred). */
export async function resolveProject(projectKey) {
  const r = await call('GET', route`/rest/api/3/project/${projectKey}`);
  if (!r.ok) throw new Error(`Could not read project ${projectKey} (HTTP ${r.status})`);
  const types = (r.data.issueTypes || []).filter((t) => !t.subtask);
  const pick =
    types.find((t) => /^task$/i.test(t.name)) ||
    types.find((t) => /^(story|bug|incident|service request)$/i.test(t.name)) ||
    types[0];
  if (!pick) throw new Error(`Project ${projectKey} has no issue type the app can use`);
  return { projectId: r.data.id, projectKey: r.data.key, projectName: r.data.name, issueTypeId: pick.id, issueTypeName: pick.name };
}

/** Site origin from an issue's self link. Forge apps get api.atlassian.com links, which are not browsable. */
function siteFromSelf(self) {
  try {
    const origin = new URL(self).origin;
    return /api\.atlassian\.com$/i.test(new URL(self).hostname) ? null : origin;
  } catch {
    return null;
  }
}

/** Clean a site URL down to its https origin, or null. */
export function cleanSiteUrl(u) {
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' || /api\.atlassian\.com$/i.test(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Ask Jira for its own base URL (used when the UI context has no siteUrl). */
export async function fetchSiteUrl() {
  try {
    const r = await call('GET', route`/rest/api/3/serverInfo`);
    return r.ok ? cleanSiteUrl(r.data?.baseUrl) : null;
  } catch {
    return null;
  }
}

export function issueUrl(siteUrl, key) {
  return siteUrl && key ? `${siteUrl}/browse/${key}` : null;
}

async function postIssue(config, { summary, description, labels }, asUser) {
  const fields = {
    project: { key: config.projectKey },
    issuetype: { id: config.issueTypeId },
    summary: summary.slice(0, 250),
    description: adf(typeof description === 'function' ? description(asUser) : description),
  };
  let r = await call('POST', route`/rest/api/3/issue`, { fields: { ...fields, labels } }, asUser);
  if (!r.ok && r.status === 400) r = await call('POST', route`/rest/api/3/issue`, { fields }, asUser);
  return r;
}

/**
 * Create an issue. Retries without labels if the project's create screen has no labels field.
 * With asUser, the issue is created as the signed-in user, so Jira's Reporter and history show who
 * asked (the app itself stores no account IDs). Falls back to the app if the user has not granted access.
 */
export async function createIssue(config, { summary, description, labels = [] }, { asUser = false } = {}) {
  if (!config.projectKey || !config.issueTypeId) return null;
  let r = null;
  let byUser = false;
  if (asUser) {
    try {
      r = await postIssue(config, { summary, description, labels }, true);
      byUser = r.ok;
      if (!r.ok) console.warn('createIssue as user failed, using app', r.status);
    } catch (e) {
      console.warn('createIssue as user not possible, using app', e?.message || e);
    }
  }
  if (!byUser) r = await postIssue(config, { summary, description, labels }, false);
  if (!r.ok) {
    console.error('createIssue failed', r.status, JSON.stringify(r.data).slice(0, 500));
    return null;
  }
  const site = config.siteUrl || siteFromSelf(r.data.self);
  return { key: r.data.key, url: issueUrl(site, r.data.key), byUser };
}

export async function addComment(issueKey, text, { asUser = false } = {}) {
  if (!issueKey) return false;
  if (asUser) {
    // Written as the signed-in staff member, so Jira shows who confirmed. Falls back to the app.
    try {
      const u = await call('POST', route`/rest/api/3/issue/${issueKey}/comment`, { body: adf(text) }, true);
      if (u.ok) return true;
    } catch (e) {
      console.warn('addComment as user not possible, using app', e?.message || e);
    }
  }
  const r = await call('POST', route`/rest/api/3/issue/${issueKey}/comment`, { body: adf(text) });
  if (!r.ok) console.error('addComment failed', issueKey, r.status);
  return r.ok;
}

/** Move the issue to the first transition whose target status is in the Done category. */
export async function transitionToDone(issueKey) {
  if (!issueKey) return false;
  const r = await call('GET', route`/rest/api/3/issue/${issueKey}/transitions`);
  if (!r.ok) return false;
  const t = (r.data.transitions || []).find((x) => x.to?.statusCategory?.key === 'done');
  if (!t) return false;
  const p = await call('POST', route`/rest/api/3/issue/${issueKey}/transitions`, { transition: { id: t.id } });
  return p.ok;
}
