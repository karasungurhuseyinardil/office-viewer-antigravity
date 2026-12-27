import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readArchiveEntry, tarReadArgs } from '../src/archive';

const dir = mkdtempSync(join(tmpdir(), 'ov-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Uncompressed tar, written by hand so that any entry name is possible. */
function tar(entries: [name: string, text: string][]): Buffer {
  const parts = entries.map(([name, text]) => {
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(text.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write('0', 156);
    h.write('ustar\x0000', 257);
    h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    const body = Buffer.alloc(Math.ceil(text.length / 512) * 512);
    body.write(text);
    return Buffer.concat([h, body]);
  });
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

const hasBsdtar = () => {
  try {
    const cmd = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : process.platform === 'darwin' ? 'tar' : 'bsdtar';
    return /bsdtar/.test(execFileSync(cmd, ['--version']).toString());
  } catch {
    return false;
  }
};

test('entry names never become tar options', () => {
  const args = tarReadArgs('a.tar', '--use-compress-program=calc');
  assert.equal(args.indexOf('--'), args.length - 2);
  assert.equal(args.at(-1), '--use-compress-program=calc');
});

test('odd entry names open the right file', { skip: !hasBsdtar() && 'bsdtar is not installed' }, async () => {
  const path = join(dir, 'odd.tar');
  const entries: [string, string][] = [['a[1].txt', 'BRACKET'], ['a1.txt', 'PLAIN'], ['--version', 'OPTION'], ['b*.txt', 'STAR'], ['bc.txt', 'BC'], ['./dot.txt', 'DOT']];
  writeFileSync(path, tar(entries));
  for (const [name, text] of entries) assert.equal((await readArchiveEntry(path, name.replace(/^\.\//, ''))).toString(), text, name);
});
