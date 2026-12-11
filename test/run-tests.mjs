// Bundles the app backend with Forge APIs replaced by in-memory mocks, then runs the tests.
import { build } from 'esbuild';
import { fileURLToPath } from 'url';
import path from 'path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'test', '.bundle.mjs');
await build({
  entryPoints: [path.join(root, 'test', 'tests.js')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: out,
  logLevel: 'error',
  alias: {
    '@forge/kvs': path.join(root, 'test/mocks/kvs.js'),
    '@forge/api': path.join(root, 'test/mocks/api.js'),
    '@forge/resolver': path.join(root, 'test/mocks/resolver.js'),
  },
});
await import(out);
