const mem = new Map();
const secrets = new Map();
export const kvs = {
  get: async (k) => (mem.has(k) ? structuredClone(mem.get(k)) : undefined),
  set: async (k, v) => { mem.set(k, structuredClone(v)); },
  delete: async (k) => { mem.delete(k); },
  getSecret: async (k) => secrets.get(k),
  setSecret: async (k, v) => { secrets.set(k, v); },
};
export const __reset = () => { mem.clear(); secrets.clear(); };
export const __mem = mem;
