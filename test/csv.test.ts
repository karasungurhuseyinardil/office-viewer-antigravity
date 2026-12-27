import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvValue, parseCsv, writeCsv } from '../shared/csv';

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(b);
const values = (s: string) => parseCsv(bytes(s)).rows.map((r) => r.raw.map(csvValue));
const edit = (r: number, c: number, v: string) => new Map([[r, new Map([[c, v]])]]);

test('an unedited file is written back byte for byte', () => {
  for (const s of [
    'kod;tutar\r\n007;1,50\r\n05321234567;x\r\n',
    'ID,name\n1,"a, ""b"""\n\n2,"line\nbreak"',
    '\uFEFFa\tb\r\n1\t2\r\n',
    'sep=;\r\na;b,c\r\n1;2\r\n',
    'a,b\r1,2\r',
    '',
  ]) assert.equal(text(writeCsv(parseCsv(bytes(s)), new Map())), s, JSON.stringify(s));
});

test('only the edited cell changes, line endings stay', () => {
  const file = parseCsv(bytes('kod;tutar\r\n007;"1,50"\r\n'));
  assert.equal(text(writeCsv(file, edit(1, 0, '008'))), 'kod;tutar\r\n008;"1,50"\r\n');
  assert.equal(text(writeCsv(file, edit(1, 1, 'a;"b"'))), 'kod;tutar\r\n007;"a;""b"""\r\n');
});

test('cells below and beside the data are added', () => {
  assert.equal(text(writeCsv(parseCsv(bytes('a,b\r\n1,2')), edit(3, 1, 'x'))), 'a,b\r\n1,2\r\n,\r\n,x\r\n');
  assert.equal(text(writeCsv(parseCsv(bytes('a\n')), edit(0, 2, 'c'))), 'a,,c\n');
  assert.equal(text(writeCsv(parseCsv(bytes('a\n')), edit(5, 0, ''))), 'a\n');
});

test('quoted fields and delimiters are read', () => {
  assert.deepEqual(values('a,"b;c;d;e"\n1,"2 ""x"""\n'), [['a', 'b;c;d;e'], ['1', '2 "x"']]);
});

test('UTF-16 stays UTF-16, Windows-1254 becomes UTF-8 with BOM', () => {
  const utf16 = new Uint8Array(Buffer.from('\uFEFFa\tş\r\n', 'utf16le'));
  assert.deepEqual(writeCsv(parseCsv(utf16), new Map()), utf16);
  assert.equal(text(writeCsv(parseCsv(new Uint8Array([0xfe, 0x3b, 0x61])), new Map())), '\uFEFFş;a');
});
