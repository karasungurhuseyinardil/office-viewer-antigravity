import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DocState } from '../src/providers/docState';

const v1 = { mtime: 1, size: 10 };
const v2 = { mtime: 2, size: 10 };

test('a file changed elsewhere reloads, or asks when there are unsaved edits', () => {
  const s = new DocState();
  s.loaded(v1);
  assert.equal(s.onDiskChange(v1), 'nothing');
  assert.equal(s.onDiskChange(undefined), 'nothing'); // deleted: keep showing it
  assert.equal(s.onDiskChange(v2), 'reload');
  s.edited(1);
  assert.equal(s.onDiskChange(v2), 'ask');
  assert.ok(s.changedOnDisk(v2));
});

test('our own save is not a foreign change', () => {
  const s = new DocState();
  s.loaded(v1);
  s.edited(1);
  assert.equal(s.saved(1, v2), false);
  assert.equal(s.dirty, false);
  assert.equal(s.onDiskChange(v2), 'nothing');
});

test('typing during a save leaves the document unsaved', () => {
  const s = new DocState();
  s.loaded(v1);
  s.edited(1);
  s.edited(2); // arrives after the content was collected
  assert.equal(s.saved(1, v2), true);
  assert.equal(s.dirty, true);
  assert.equal(s.saved(2, v2), false);
});

test('edit numbers restart when the page is loaded again', () => {
  const s = new DocState();
  s.loaded(v1);
  s.edited(9);
  s.saved(9, v1);
  s.pageLoaded();
  s.edited(1);
  assert.equal(s.saved(1, v2), false);
});
