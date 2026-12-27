// CSV reading and writing that leaves untouched cells exactly as they were in the file:
// quotes, delimiter, line endings and encoding are kept, only edited cells are rewritten.

export type CsvEncoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be';

interface CsvRow {
  /** Fields as written in the file, quotes included. */
  raw: string[];
  /** Line ending after the row ('' for a last line without one). */
  eol: string;
}

export interface CsvFile {
  sep: string;
  encoding: CsvEncoding;
  /** Excel's "sep=;" first line, kept but not shown. */
  preamble: string;
  rows: CsvRow[];
}

/** Text + the encoding it is saved back in. Old Turkish Excel exports (Windows-1254) become UTF-8 with BOM. */
function decode(bytes: Uint8Array): { text: string; encoding: CsvEncoding } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'utf-16le' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'utf-16be' };
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: bom ? 'utf-8-bom' : 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1254').decode(bytes), encoding: 'utf-8-bom' };
  }
}

function encode(text: string, encoding: CsvEncoding): Uint8Array {
  if (encoding === 'utf-8') return new TextEncoder().encode(text);
  if (encoding === 'utf-8-bom') return new TextEncoder().encode('\uFEFF' + text);
  const out = new Uint8Array((text.length + 1) * 2);
  const view = new DataView(out.buffer);
  const little = encoding === 'utf-16le';
  view.setUint16(0, 0xfeff, little);
  for (let i = 0; i < text.length; i++) view.setUint16((i + 1) * 2, text.charCodeAt(i), little);
  return out;
}

/** Most frequent of ; tab , in the first line, ignoring quoted text (Turkish Excel uses ";"). */
function guessSeparator(text: string): string {
  const first = (/^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(text)?.[0] ?? '').replace(/"(?:[^"]|"")*"/g, '');
  const count = (ch: string) => first.split(ch).length - 1;
  return [';', '\t', ','].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
}

export function parseCsv(bytes: Uint8Array): CsvFile {
  const { text: full, encoding } = decode(bytes);
  const pre = /^sep=(.)\r?\n/i.exec(full);
  const preamble = pre?.[0] ?? '';
  const text = full.slice(preamble.length);
  const sep = pre?.[1] ?? guessSeparator(text);

  const rows: CsvRow[] = [];
  let raw: string[] = [];
  let start = 0;
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text[i] === '"' && i === start) {
      // Quoted field: ends at a quote that is not doubled.
      i++;
      while (i < n) {
        if (text[i] !== '"') i++;
        else if (text[i + 1] === '"') i += 2;
        else break;
      }
      i++;
      continue;
    }
    const ch = text[i];
    if (ch === sep) {
      raw.push(text.slice(start, i));
      start = ++i;
    } else if (ch === '\n' || ch === '\r') {
      raw.push(text.slice(start, i));
      const eol = ch === '\r' && text[i + 1] === '\n' ? '\r\n' : ch;
      rows.push({ raw, eol });
      raw = [];
      i += eol.length;
      start = i;
    } else i++;
  }
  if (start < n || raw.length) rows.push({ raw: [...raw, text.slice(start)], eol: '' });
  return { sep, encoding, preamble, rows };
}

/** What a cell shows: outer quotes removed, doubled quotes single. */
export function csvValue(raw: string): string {
  const m = /^"((?:[^"]|"")*)"?([\s\S]*)$/.exec(raw);
  return m ? m[1].replace(/""/g, '"') + m[2] : raw;
}

function quote(value: string, sep: string): string {
  return value.includes(sep) || /["\r\n]/.test(value) || value !== value.trim() ? `"${value.replace(/"/g, '""')}"` : value;
}

/** File bytes with `edits` (row -> column -> new text) applied. */
export function writeCsv(file: CsvFile, edits: Map<number, Map<number, string>>): Uint8Array {
  const eol = file.rows.find((r) => r.eol)?.eol ?? '\n';
  const rows = file.rows.slice();
  for (const r of [...edits.keys()].sort((a, b) => a - b)) {
    const cells = edits.get(r)!;
    if (r >= rows.length && ![...cells.values()].some(Boolean)) continue; // emptied cell below the data
    while (rows.length <= r) {
      const last = rows.length - 1;
      if (last >= 0 && !rows[last].eol) rows[last] = { ...rows[last], eol };
      rows.push({ raw: Array.from({ length: rows[0]?.raw.length ?? 1 }, () => ''), eol });
    }
    const raw = rows[r].raw.slice();
    for (const [c, value] of cells) {
      if (c >= raw.length && !value) continue;
      while (raw.length <= c) raw.push('');
      raw[c] = quote(value, file.sep);
    }
    rows[r] = { ...rows[r], raw };
  }
  return encode(file.preamble + rows.map((r) => r.raw.join(file.sep) + r.eol).join(''), file.encoding);
}
