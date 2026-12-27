import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backupKey, orphanBackups, packBackup, unpackBackup } from '../src/providers/backupFile';

test('backup keeps the bytes and the disk version they are based on', () => {
  const bytes = new Uint8Array([0, 10, 13, 255, 10]);
  const back = unpackBackup(packBackup(bytes, { mtime: 5, size: 7 }));
  assert.deepEqual([...back.bytes], [...bytes]);
  assert.deepEqual(back.stamp, { mtime: 5, size: 7 });
  assert.equal(unpackBackup(packBackup(bytes, undefined)).stamp, undefined);
});

test('backup of an older version is read as plain bytes', () => {
  const old = new TextEncoder().encode('kod;tutar\r\n007;1\r\n');
  assert.deepEqual(unpackBackup(old), { bytes: old });
});

test('only backups of editors that no longer run are picked up', () => {
  const [a, b] = [backupKey('a'), backupKey('b')];
  const names = [`${a}.1`, `${a}.2`, `${a}.${process.pid}`, `${b}.1`, `${a}.1.tmp`, 'x'];
  assert.deepEqual(orphanBackups(names, a, (pid) => pid === 2), [`${a}.1`]);
});
