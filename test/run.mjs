// Bundles test/*.test.ts (with a stand-in for the "vscode" module) and runs them with node --test.
import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const outdir = mkdtempSync(join(tmpdir(), 'office-viewer-tests-'));
const only = process.argv[2] ?? '';
await esbuild.build({
  entryPoints: readdirSync('test').filter((f) => f.endsWith('.test.ts') && f.includes(only)).map((f) => join('test', f)),
  outdir,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: 'inline',
  logLevel: 'warning',
  alias: { vscode: './test/vscode-stub.ts' },
});
const files = readdirSync(outdir).filter((f) => f.endsWith('.js')).map((f) => join(outdir, f).replace(/\\/g, '/'));
const { status } = spawnSync(process.execPath, ['--enable-source-maps', '--test', ...files], { stdio: 'inherit' });
rmSync(outdir, { recursive: true, force: true });
process.exit(status ?? 1);
