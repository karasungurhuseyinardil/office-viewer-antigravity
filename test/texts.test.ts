import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Uri } from './vscode-stub';
import { standaloneHtml } from '../src/convert/pdf';
import { fileName } from '../src/notes/index';

const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));

test('a "%" in a file name is harmless', () => {
  assert.equal(fileName(Uri.file('/x/100% rapor.docx') as never), '100% rapor.docx');
  assert.equal(fileName(Uri.file('/x/a%20b.docx') as never), 'a%20b.docx');
});

test('exported pages cannot run scripts', () => {
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(standaloneHtml('t', '<script>1</script>'))?.[1] ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /script-src/);
});

test('program paths cannot be set by a project', () => {
  const props = json('package.json').contributes.configuration.properties;
  for (const key of Object.keys(props).filter((k) => /path$/i.test(k))) assert.equal(props[key].scope, 'machine', key);
});

test('every language has every manifest text', () => {
  const keys = Object.keys(json('package.nls.json')).sort();
  for (const lang of ['tr', 'es', 'fr']) assert.deepEqual(Object.keys(json(`package.nls.${lang}.json`)).sort(), keys, lang);
  const used = [...readFileSync('package.json', 'utf8').matchAll(/"%([\w.]+)%"/g)].map((m) => m[1]);
  assert.deepEqual(used.filter((k) => !keys.includes(k)), []);
});
