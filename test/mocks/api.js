export const calls = [];
let n = 100;
export const route = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const respond = (status, data) => ({ ok: status < 300, status, text: async () => JSON.stringify(data) });
export const webTrigger = { getUrl: async () => 'https://example.atlassian-dev.net/x1/webtrigger' };
export const userAuth = { mode: 'ok' }; // 'ok' | 'throw' | 'forbidden'
const client = (as) => ({
    requestJira: async (path, opts = {}) => {
      const method = opts.method || 'GET';
      const body = opts.body ? JSON.parse(opts.body) : null;
      if (as === 'user' && userAuth.mode === 'throw') throw new Error('NEEDS_AUTHENTICATION_ERR');
      if (as === 'user' && userAuth.mode === 'forbidden') { calls.push({ method, path, body, as }); return respond(403, { errorMessages: ['no permission'] }); }
      calls.push({ method, path, body, as });
      if (method === 'GET' && /\/rest\/api\/3\/project\//.test(path)) return respond(200, { id: '10000', key: 'WARD', name: 'Ward 3', issueTypes: [{ id: '1', name: 'Epic', subtask: false }, { id: '2', name: 'Task', subtask: false }, { id: '3', name: 'Subtask', subtask: true }] });
      if (method === 'POST' && path === '/rest/api/3/issue') { n++; return respond(201, { id: String(n), key: `WARD-${n}`, self: `https://api.atlassian.com/ex/jira/abc-cloud-id/rest/api/3/issue/${n}` }); }
      if (method === 'GET' && path === '/rest/api/3/serverInfo') return respond(200, { baseUrl: 'https://zovtra.atlassian.net', version: '1001.0.0' });
      if (method === 'POST' && /\/comment$/.test(path)) return respond(201, { id: 'c1' });
      if (method === 'GET' && /\/transitions$/.test(path)) return respond(200, { transitions: [{ id: '11', to: { statusCategory: { key: 'indeterminate' } } }, { id: '31', to: { statusCategory: { key: 'done' } } }] });
      if (method === 'POST' && /\/transitions$/.test(path)) return respond(204, {});
      return respond(404, { error: 'not mocked' });
    },
});
const api = {
  asApp: () => client('app'),
  asUser: () => client('user'),
};
export default api;
