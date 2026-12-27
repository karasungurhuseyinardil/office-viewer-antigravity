import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editText, parseDate, parseInput, parseNumber } from '../shared/cellInput';

test('codes stay text', () => {
  for (const s of ['007', '0532 123 45 67', '532 123 45 67', '12345678901234567890', '+905321234567', '1-2']) assert.deepEqual(parseInput(s, undefined, false, 'tr'), { t: 's', v: s });
});

test('separators follow the UI language', () => {
  assert.equal(parseNumber('1.250', 'tr'), 1250);
  assert.equal(parseNumber('1.250', 'en'), 1.25);
  assert.equal(parseNumber('1,250', 'en'), 1250);
  assert.equal(parseNumber('1.234.567,89', 'tr'), 1234567.89);
  assert.equal(parseNumber('1,50', 'tr'), 1.5);
  assert.equal(parseNumber('0.250', 'tr'), 0.25);
  assert.equal(parseNumber('-3', 'fr'), -3);
});

test('showing a value and typing it back changes nothing', () => {
  for (const lang of ['en', 'tr', 'es', 'fr'] as const) {
    for (const v of [0, 5, -1.234, 1250, 0.001, 1234567.891]) assert.deepEqual(parseInput(editText({ t: 'n', v }, false, lang), { t: 'n', v }, false, lang), { t: 'n', v }, `${lang} ${v}`);
    for (const v of [46381, 46381.5, 46381 + 3661 / 86400]) {
      const back = parseInput(editText({ t: 'n', v }, true, lang), { t: 'n', v }, true, lang);
      assert.ok(back.t === 'n' && Math.abs(back.v - v) < 1e-6, `${lang} ${v}`);
    }
  }
});

test('dates, percentages and text cells keep their kind', () => {
  assert.equal(parseDate('25.12.2026', 'tr'), 46381);
  assert.equal(parseDate('12/25/2026', 'en'), 46381);
  assert.equal(parseDate('2026-12-25', 'fr'), 46381);
  assert.equal(parseDate('31.02.2026', 'tr'), undefined);
  assert.deepEqual(parseInput('30%', { t: 'n', v: 0.25, z: '0%' }, false, 'tr'), { t: 'n', v: 0.3 });
  assert.deepEqual(parseInput('124', { t: 's', v: '123' }, false, 'tr'), { t: 's', v: '124' });
  assert.deepEqual(parseInput('12', { t: 's', v: 'x', z: '@' }, false, 'tr'), { t: 's', v: '12' });
});
