const mem = new Map();
const secrets = new Map();
// Usage log so tests can check what each call reads and writes (Forge bills KVS by bytes).
export const __io = { reads: [], writes: [] };
export const kvs = {
  get: async (k) => { __io.reads.push(k); return mem.has(k) ? structuredClone(mem.get(k)) : undefined; },
  set: async (k, v) => { __io.writes.push(k); mem.set(k, structuredClone(v)); },
  delete: async (k) => { mem.delete(k); },
  getSecret: async (k) => secrets.get(k),
  setSecret: async (k, v) => { secrets.set(k, v); },
};
export const __reset = () => { mem.clear(); secrets.clear(); };
export const __mem = mem;
