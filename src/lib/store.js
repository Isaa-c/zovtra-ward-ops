// Thin wrapper over Forge KVS so the service code stays readable.
import { kvs } from '@forge/kvs';

const KEYS = ['config', 'state', 'history', 'events', 'tasks', 'cooldowns', 'commands'];

const DEFAULTS = {
  config: { mode: 'demo', robotName: 'Zovtra Ward Robot', projectKey: null, issueTypeId: null, siteUrl: null, demoStart: null },
  state: null,
  history: [],
  events: [],
  tasks: [],
  cooldowns: {},
  commands: { cancel: false },
};

/**
 * Load only the keys a caller needs. Forge bills KVS by bytes read, and the sensor history is by
 * far the largest item, so robot check-ins and small actions never read it.
 */
export async function loadAll(keys = KEYS) {
  const want = keys.filter((k) => KEYS.includes(k));
  const values = await Promise.all(want.map((k) => kvs.get(k)));
  const out = {};
  want.forEach((k, i) => {
    out[k] = values[i] === undefined || values[i] === null ? structuredClone(DEFAULTS[k]) : values[i];
  });
  if (out.config) out.config = { ...DEFAULTS.config, ...out.config };
  return out;
}

export const ALL_KEYS = KEYS;

export async function save(parts) {
  await Promise.all(Object.entries(parts).map(([k, v]) => kvs.set(k, v)));
}

export async function clearData() {
  await Promise.all(['state', 'history', 'events', 'tasks', 'cooldowns', 'commands'].map((k) => kvs.delete(k)));
}

export async function getRobotToken() {
  return kvs.getSecret('robotToken');
}

export async function setRobotToken(token) {
  await kvs.setSecret('robotToken', token);
}
