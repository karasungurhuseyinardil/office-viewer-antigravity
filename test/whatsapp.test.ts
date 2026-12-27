import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatToWhatsApp, forWhatsApp, markdownToWhatsApp } from '../shared/whatsapp';

const REPLY = `Bahçe planı hazır, yapılacaklar:

1. **Çim biçme günü:** %50 bitti, kalan %50.
2. **Fidan sayısı fazla:** Toplam 12 yerine \`15\` fidan ₺ dahil.

İlk ikisi **bugün**, kalanı yarın.`;
const WANTED = `Bahçe planı hazır, yapılacaklar:

1. *Çim biçme günü:* %50 bitti, kalan %50.
2. *Fidan sayısı fazla:* Toplam 12 yerine 15 fidan ₺ dahil.

İlk ikisi *bugün*, kalanı yarın.`;

test('an answer copied with the button', () => {
  assert.equal(forWhatsApp(REPLY, [REPLY]), WANTED);
  assert.equal(forWhatsApp(REPLY.replace(/\n/g, '\r\n'), []), WANTED);
});

test('selected text gets numbers and bold back', () => {
  // What the browser gives for a selection: no list numbers, no marks.
  const selected = WANTED.replace(/\*/g, '').replace(/^\d\. /gm, '');
  assert.equal(forWhatsApp(selected, ['Başka **cevap**.', REPLY]), WANTED);
  assert.equal(forWhatsApp(selected.replace('dahil.\n\n', 'dahil.\n'), [REPLY]), WANTED); // Chrome drops the empty line after a list
});

test('part of a line keeps the bold inside it', () => {
  assert.equal(forWhatsApp('biçme günü: %50 bitti', [REPLY]), '*biçme günü:* %50 bitti');
  assert.equal(forWhatsApp('Çim biçme', [REPLY]), '*Çim biçme*');
});

test('text that is not from the chat stays as it is', () => {
  assert.equal(forWhatsApp('  2*3*4 = 24\nson_durum_1', [REPLY]), '2*3*4 = 24\nson_durum_1');
  assert.equal(forWhatsApp('Merhaba dünya, nasılsın', [REPLY]), 'Merhaba dünya, nasılsın');
});

test('headings, lists, links, tables and code', () => {
  const md = '## Sonuç **iyi**\n\n- [x] bitti\n- *eğik* ve ~~eski~~\n  - iç\n\n[site](https://a.co/x) [dosya](src/a.ts) https://b.co\n\n---\n\n| Ad | Adet |\n|---|---|\n| **x** | 2 |\n\n```js\na = `**b**`;\n```\n\n> not &amp; ek';
  assert.equal(markdownToWhatsApp(md), '*Sonuç iyi*\n\n- ☑ bitti\n- _eğik_ ve ~eski~\n   - iç\n\nsite (https://a.co/x) dosya https://b.co\n\n*Ad* | *Adet*\n*x* | 2\n\n```\na = `**b**`;\n```\n\n> not & ek');
});

test('no stray marks where WhatsApp would show them', () => {
  assert.equal(markdownToWhatsApp("**kalın**lık, **Excel**'de, **a*b**, **Not: **son"), "kalınlık, *Excel*'de, a*b, *Not:* son");
});

test('automatic: only text from the chat, and never code', () => {
  assert.equal(chatToWhatsApp(REPLY, [REPLY]), WANTED);
  const [first, ...rest] = REPLY.split('\n\n');
  assert.equal(chatToWhatsApp(REPLY, [rest.join('\n\n'), first]), WANTED); // stored in two pieces
  assert.equal(chatToWhatsApp('# Başka\n\n**yerden** kopyalanan `metin`', [REPLY]), undefined);
  const code = 'const a = 2 ** 3;\n// **not** bold\nrun(`x`);';
  const withCode = `Şunu **çalıştır**:\n\n\`\`\`js\n${code}\n\`\`\`\n\nve \`npm run **x**\``;
  assert.equal(chatToWhatsApp(code, [withCode]), undefined);
  assert.equal(chatToWhatsApp('npm run **x**', [withCode]), undefined);
  assert.equal(forWhatsApp(code, [withCode]), code);
});
