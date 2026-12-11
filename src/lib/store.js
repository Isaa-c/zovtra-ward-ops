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

export async function loadAll() {
  const values = await Promise.all(KEYS.map((k) => kvs.get(k)));
  const out = {};
  KEYS.forEach((k, i) => {
    out[k] = values[i] === undefined || values[i] === null ? structuredClone(DEFAULTS[k]) : values[i];
  });
  out.config = { ...DEFAULTS.config, ...out.config };
  return out;
}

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
