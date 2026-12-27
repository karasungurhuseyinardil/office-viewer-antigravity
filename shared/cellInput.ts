// Turns text typed into a spreadsheet cell into a value, and a value back into editable text.
import type { Lang } from './i18n';
import type { CellEdit } from './xlsxPatch';

/** What the cell held before the edit. */
export interface CellBefore {
  /** SheetJS cell type: n, s, b, d, e, z. */
  t?: string;
  v?: unknown;
  /** Number format, e.g. "0.00%" or "dd.mm.yyyy". */
  z?: string | number;
}

const DAY_MS = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);

/** Decimal separator of the UI language; the other of "." and "," groups thousands. */
const decimalOf = (lang: Lang) => (lang === 'en' ? '.' : ',');

/**
 * Number the user meant, or undefined when the text must stay text: leading zeros (007),
 * spaced numbers (0532 123 45 67) and more digits than Excel can store are codes, not amounts.
 */
export function parseNumber(text: string, lang: Lang): number | undefined {
  const s = text.trim();
  const dec = decimalOf(lang);
  const group = dec === '.' ? ',' : '.';
  const esc = (c: string) => (c === '.' ? '\\.' : c);
  let plain: string | undefined;
  if (new RegExp(`^-?[1-9]\\d{0,2}(${esc(group)}\\d{3})+(${esc(dec)}\\d+)?$`).test(s)) plain = s.split(group).join('').replace(dec, '.');
  else if (/^-?(0|[1-9]\d*)([.,]\d+)?$/.test(s)) plain = s.replace(',', '.');
  if (plain === undefined) return undefined;
  const digits = plain.replace(/^-?0*\.?0*/, '').replace('.', '');
  return digits.length > 15 ? undefined : Number(plain);
}

/** Excel serial number of a typed date, e.g. 25.12.2026, 2026-12-25 14:30 (12/25/2026 in English). */
export function parseDate(text: string, lang: Lang): number | undefined {
  const m = /^(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text.trim());
  if (!m) return undefined;
  let [y, mo, d] = [0, 0, 0];
  if (m[1].length === 4) [y, mo, d] = [Number(m[1]), Number(m[3]), Number(m[4])];
  else if (m[4].length !== 4) return undefined;
  else if (lang === 'en' && m[2] === '/') [mo, d, y] = [Number(m[1]), Number(m[3]), Number(m[4])];
  else [d, mo, y] = [Number(m[1]), Number(m[3]), Number(m[4])];
  const [h, min, s] = [Number(m[5] ?? 0), Number(m[6] ?? 0), Number(m[7] ?? 0)];
  const time = Date.UTC(y, mo - 1, d);
  const back = new Date(time);
  if (back.getUTCDate() !== d || back.getUTCMonth() !== mo - 1 || h > 23 || min > 59 || s > 59) return undefined;
  const serial = (time - EPOCH) / DAY_MS;
  return serial < 61 ? undefined : serial + (h * 3600 + min * 60 + s) / 86400; // before March 1900 Excel counts differently
}

function dateText(serial: number, lang: Lang): string {
  const d = new Date(EPOCH + Math.round(serial * 86400) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  const [day, month, year] = [p(d.getUTCDate()), p(d.getUTCMonth() + 1), String(d.getUTCFullYear())];
  const date = lang === 'en' ? `${month}/${day}/${year}` : lang === 'tr' ? `${day}.${month}.${year}` : `${day}/${month}/${year}`;
  const [h, m, s] = [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()];
  return h || m || s ? `${date} ${p(h)}:${p(m)}${s ? `:${p(s)}` : ''}` : date;
}

/** Text shown while a cell is being edited. Typing the same text back gives the same value. */
export function editText(cell: CellBefore & { f?: string }, isDate: boolean, lang: Lang): string {
  if (cell.f) return '=' + cell.f;
  if (cell.v === undefined || cell.v === null) return '';
  if (cell.t === 'n' && typeof cell.v === 'number') {
    if (isDate && cell.v >= 61) return dateText(cell.v, lang);
    return String(cell.v).replace('.', decimalOf(lang));
  }
  return String(cell.v);
}

export function parseInput(text: string, before: CellBefore | undefined, isDate: boolean, lang: Lang): CellEdit {
  if (text === '') return { t: 'clear' };
  if (text.startsWith('=') && text.length > 1) return { t: 'f', f: text.slice(1) };
  const format = String(before?.z ?? '');
  // Cells formatted as text, and numbers kept as text (codes), stay text.
  const textCell = format === '@' || (before?.t === 's' && parseNumber(String(before.v), lang) !== undefined);
  if (!textCell) {
    if (isDate) {
      const date = parseDate(text, lang);
      if (date !== undefined) return { t: 'n', v: date };
    }
    const percent = format.includes('%') && /%\s*$/.test(text) ? parseNumber(text.replace(/%\s*$/, ''), lang) : undefined;
    if (percent !== undefined) return { t: 'n', v: Number((percent / 100).toPrecision(15)) };
    const n = parseNumber(text, lang);
    if (n !== undefined) return { t: 'n', v: n };
    // TRUE / FALSE in the UI languages (en, tr, es, fr).
    if (/^(true|false|doğru|yanlış|verdadero|falso|vrai|faux)$/i.test(text.trim())) return { t: 'b', v: /^(true|doğru|verdadero|vrai)$/i.test(text.trim()) };
  }
  return { t: 's', v: text };
}
