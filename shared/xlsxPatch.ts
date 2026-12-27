// Saves cell edits into an .xlsx without touching anything else: the original package is
// opened as a zip and only the edited cells of the sheet XML are rewritten. Styles, column
// widths, charts, conditional formatting, pictures and so on stay exactly as they were.
import JSZip from 'jszip';

export type CellEdit = { t: 'clear' } | { t: 'n'; v: number } | { t: 'b'; v: boolean } | { t: 's'; v: string } | { t: 'f'; f: string };

/** Sheet name -> cell address ("B7") -> new content. */
export type WorkbookEdits = Map<string, Map<string, CellEdit>>;

export interface XmlTools {
  parse(xml: string): Document;
  serialize(doc: Document): string;
}

/** DOMParser / XMLSerializer of the webview. */
export const browserXml = (): XmlTools => ({
  parse(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const error = doc.getElementsByTagName('parsererror')[0];
    if (error) throw new Error(error.textContent ?? 'invalid XML');
    return doc;
  },
  serialize: (doc) => new XMLSerializer().serializeToString(doc),
});

export interface CellRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

/** Cells that can't be edited on their own without breaking the file. */
export interface SheetLocks {
  /** Multi-cell array formulas: Excel only changes them as a whole. */
  arrays: CellRange[];
  /** Header and total rows of tables: the text is also stored in the table definition. */
  tables: CellRange[];
}

// ---------- Addresses ----------

export function decodeAddr(addr: string): { r: number; c: number } {
  const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(addr);
  if (!m) throw new Error(`bad cell address ${addr}`);
  let c = 0;
  for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64;
  return { r: Number(m[2]) - 1, c: c - 1 };
}

export function encodeAddr(r: number, c: number): string {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s + (r + 1);
}

export function decodeRange(ref: string): CellRange {
  const [a, b] = ref.split(':');
  const s = decodeAddr(a);
  const e = decodeAddr(b ?? a);
  return { r1: s.r, c1: s.c, r2: e.r, c2: e.c };
}

export const inRange = (x: CellRange, r: number, c: number) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2;

// ---------- Package parts ----------

const children = (node: Element, name: string) => Array.from(node.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).localName === name);
const child = (node: Element, name: string): Element | undefined => children(node, name)[0];
const byName = (doc: Document, name: string) => Array.from(doc.getElementsByTagNameNS('*', name));

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

const relsPath = (part: string) => part.replace(/([^/]*)$/, '_rels/$1.rels');

interface Rel {
  id: string;
  type: string;
  target: string;
}

async function readRels(zip: JSZip, part: string, xml: XmlTools): Promise<Rel[]> {
  const text = await zip.file(relsPath(part))?.async('string');
  if (!text) return [];
  return byName(xml.parse(text), 'Relationship')
    .filter((r) => r.getAttribute('TargetMode') !== 'External')
    .map((r) => ({ id: r.getAttribute('Id') ?? '', type: r.getAttribute('Type') ?? '', target: resolvePath(part, r.getAttribute('Target') ?? '') }));
}

interface Package {
  zip: JSZip;
  workbookPath: string;
  workbook: Document;
  rels: Rel[];
  /** Sheet name -> path of its XML. */
  sheets: Map<string, string>;
}

async function openPackage(bytes: Uint8Array, xml: XmlTools): Promise<Package> {
  const zip = await JSZip.loadAsync(bytes);
  const workbookPath = (await readRels(zip, '', xml)).find((r) => r.type.endsWith('/officeDocument'))?.target ?? 'xl/workbook.xml';
  const text = await zip.file(workbookPath)?.async('string');
  if (!text) throw new Error('not an .xlsx package');
  const workbook = xml.parse(text);
  const rels = await readRels(zip, workbookPath, xml);
  const sheets = new Map<string, string>();
  for (const s of byName(workbook, 'sheet')) {
    const id = Array.from(s.attributes).find((a) => a.localName === 'id' && a.name !== 'id')?.value;
    const target = rels.find((r) => r.id === id)?.target;
    if (target) sheets.set(s.getAttribute('name') ?? '', target);
  }
  return { zip, workbookPath, workbook, rels, sheets };
}

/** Serialized XML with the part's original declaration (serializers differ in whether they add one). */
function writePart(zip: JSZip, path: string, original: string, doc: Document, xml: XmlTools) {
  const declaration = /^\uFEFF?\s*(<\?xml[^>]*\?>\s*)/.exec(original)?.[1] ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  zip.file(path, declaration + xml.serialize(doc).replace(/^\s*<\?xml[^>]*\?>\s*/, ''));
}

/** Finds the cells of each sheet that must not be edited one by one. */
export async function readLocks(bytes: Uint8Array, xml: XmlTools): Promise<Map<string, SheetLocks>> {
  const pkg = await openPackage(bytes, xml);
  const out = new Map<string, SheetLocks>();
  for (const [name, path] of pkg.sheets) {
    const locks: SheetLocks = { arrays: [], tables: [] };
    const text = (await pkg.zip.file(path)?.async('string')) ?? '';
    for (const m of text.matchAll(/<(?:\w+:)?f\b[^>]*\bt="(?:array|dataTable)"[^>]*>/g)) {
      const ref = /\bref="([^"]+)"/.exec(m[0])?.[1];
      if (ref?.includes(':')) locks.arrays.push(decodeRange(ref));
    }
    for (const rel of await readRels(pkg.zip, path, xml)) {
      if (!rel.type.endsWith('/table')) continue;
      const tableXml = await pkg.zip.file(rel.target)?.async('string');
      const table = tableXml ? xml.parse(tableXml).documentElement : undefined;
      const ref = table?.getAttribute('ref');
      if (!table || !ref) continue;
      const range = decodeRange(ref);
      if (table.getAttribute('headerRowCount') !== '0') locks.tables.push({ ...range, r2: range.r1 });
      if (Number(table.getAttribute('totalsRowCount') ?? 0) > 0) locks.tables.push({ ...range, r1: range.r2 });
    }
    out.set(name, locks);
  }
  return out;
}

// ---------- Formulas ----------

/** Functions Excel stores with a prefix; written without it they show #NAME?. */
const NEW_FUNCTIONS =
  'IFS|SWITCH|CONCAT|TEXTJOIN|MAXIFS|MINIFS|XLOOKUP|XMATCH|IFNA|DAYS|ISOWEEKNUM|NUMBERVALUE|FORMULATEXT|SORTBY|UNIQUE|SEQUENCE|RANDARRAY|TEXTBEFORE|TEXTAFTER|TEXTSPLIT|VSTACK|HSTACK|TOCOL|TOROW|CHOOSECOLS|CHOOSEROWS|TAKE|DROP';

export function storedFormula(formula: string): string {
  // Quoted strings and quoted sheet names are left alone.
  return formula
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(new RegExp(`(?<![\\w.])(${NEW_FUNCTIONS})(?=\\()`, 'gi'), (f) => `_xlfn.${f.toUpperCase()}`)
            .replace(/(?<![\w.])(SORT|FILTER)(?=\()/gi, (f) => `_xlfn._xlws.${f.toUpperCase()}`),
    )
    .join('');
}

// ---------- Patch ----------

/** Text allowed in XML 1.0 (control characters would make Excel refuse the file). */
// eslint-disable-next-line no-control-regex
const xmlText = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');

function setCell(doc: Document, c: Element, edit: CellEdit) {
  const ns = c.namespaceURI;
  const prefix = c.prefix ? `${c.prefix}:` : '';
  const make = (name: string, text?: string) => {
    const e = doc.createElementNS(ns, prefix + name);
    if (text !== undefined) e.appendChild(doc.createTextNode(text));
    return e;
  };
  while (c.firstChild) c.removeChild(c.firstChild);
  // "s" (the style) stays; type and metadata belong to the old value.
  for (const attr of ['t', 'cm', 'vm']) c.removeAttribute(attr);
  switch (edit.t) {
    case 'clear':
      break;
    case 'n':
      c.appendChild(make('v', String(edit.v)));
      break;
    case 'b':
      c.setAttribute('t', 'b');
      c.appendChild(make('v', edit.v ? '1' : '0'));
      break;
    case 's': {
      c.setAttribute('t', 'inlineStr');
      const text = make('t', xmlText(edit.v));
      text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      const is = make('is');
      is.appendChild(text);
      c.appendChild(is);
      break;
    }
    case 'f':
      c.appendChild(make('f', xmlText(storedFormula(edit.f)))); // no cached value: Excel calculates it on open
      break;
  }
}

/** Rewrites the edited cells of one sheet. Returns true when a formula was added, changed or removed. */
function patchSheet(doc: Document, edits: Map<string, CellEdit>, expanded: (addr: string) => string | undefined): boolean {
  const sheetData = byName(doc, 'sheetData')[0];
  if (!sheetData) throw new Error('sheet has no cell data');
  const ns = sheetData.namespaceURI;
  const prefix = sheetData.prefix ? `${sheetData.prefix}:` : '';

  // Index rows and cells. "r" is optional in the format: without it a cell follows the previous one.
  const rows: { r: number; el: Element }[] = [];
  const cells = new Map<string, Element>();
  let r = -1;
  for (const row of children(sheetData, 'row')) {
    r = row.getAttribute('r') ? Number(row.getAttribute('r')) - 1 : r + 1;
    rows.push({ r, el: row });
    let c = -1;
    for (const cell of children(row, 'c')) {
      const at = cell.getAttribute('r');
      c = at ? decodeAddr(at).c : c + 1;
      cells.set(encodeAddr(r, c), cell);
    }
  }

  const formulaOf = (addr: string) => {
    const cell = cells.get(addr);
    return cell && child(cell, 'f');
  };

  // Editing the cell that holds a shared formula would leave its followers without one:
  // write each follower's own formula first.
  const orphaned = new Set<string>();
  for (const addr of edits.keys()) {
    const f = formulaOf(addr);
    const type = f?.getAttribute('t');
    if ((type === 'array' || type === 'dataTable') && f?.getAttribute('ref')?.includes(':')) throw new Error(`${addr}: array formula`);
    if (type === 'shared' && f?.getAttribute('ref')) orphaned.add(f.getAttribute('si') ?? '');
  }
  if (orphaned.size) {
    for (const [addr, cell] of cells) {
      const f = child(cell, 'f');
      if (f?.getAttribute('t') !== 'shared' || !orphaned.has(f.getAttribute('si') ?? '') || edits.has(addr)) continue;
      const own = expanded(addr);
      if (!own) throw new Error(`${addr}: shared formula`);
      for (const attr of ['t', 'si', 'ref']) f.removeAttribute(attr);
      while (f.firstChild) f.removeChild(f.firstChild);
      f.appendChild(doc.createTextNode(own));
    }
  }

  let formulas = orphaned.size > 0;
  const used: CellRange | undefined = (() => {
    const ref = byName(doc, 'dimension')[0]?.getAttribute('ref');
    return ref ? decodeRange(ref) : undefined;
  })();

  for (const [addr, edit] of edits) {
    const at = decodeAddr(addr);
    let cell = cells.get(addr);
    if (cell && child(cell, 'f')) formulas = true;
    if (edit.t === 'f') formulas = true;
    if (!cell) {
      if (edit.t === 'clear') continue;
      let index = rows.findIndex((x) => x.r >= at.r);
      if (index < 0) index = rows.length;
      let row = rows[index]?.r === at.r ? rows[index].el : undefined;
      if (!row) {
        row = doc.createElementNS(ns, `${prefix}row`);
        row.setAttribute('r', String(at.r + 1));
        const next = rows[index]?.el;
        // A row without its own number counts from the one before it: pin it before inserting.
        if (next && !next.getAttribute('r')) next.setAttribute('r', String(rows[index].r + 1));
        sheetData.insertBefore(row, next ?? null);
        rows.splice(index, 0, { r: at.r, el: row });
      }
      row.removeAttribute('spans'); // optional hint that may no longer be true
      let c = -1;
      let before: Element | null = null;
      for (const other of children(row, 'c')) {
        const otherAt = other.getAttribute('r');
        c = otherAt ? decodeAddr(otherAt).c : c + 1;
        if (!otherAt) other.setAttribute('r', encodeAddr(at.r, c));
        if (c > at.c) {
          before = other;
          break;
        }
      }
      cell = doc.createElementNS(ns, `${prefix}c`);
      cell.setAttribute('r', addr);
      // An empty cell takes the look of its row.
      if (row.getAttribute('customFormat') === '1' && row.getAttribute('s')) cell.setAttribute('s', row.getAttribute('s')!);
      row.insertBefore(cell, before ?? children(row, 'extLst')[0] ?? null);
      cells.set(addr, cell);
      if (used) {
        used.r1 = Math.min(used.r1, at.r);
        used.c1 = Math.min(used.c1, at.c);
        used.r2 = Math.max(used.r2, at.r);
        used.c2 = Math.max(used.c2, at.c);
      }
    }
    setCell(doc, cell, edit);
  }
  if (used) byName(doc, 'dimension')[0].setAttribute('ref', used.r1 === used.r2 && used.c1 === used.c2 ? encodeAddr(used.r1, used.c1) : `${encodeAddr(used.r1, used.c1)}:${encodeAddr(used.r2, used.c2)}`);
  return formulas;
}

/** Asks Excel to recalculate everything when it opens the file. */
function requestRecalc(workbook: Document) {
  const root = workbook.documentElement;
  let calc = child(root, 'calcPr');
  if (!calc) {
    calc = workbook.createElementNS(root.namespaceURI, `${root.prefix ? `${root.prefix}:` : ''}calcPr`);
    // Position is fixed by the schema: right after these.
    const anchor = ['definedNames', 'externalReferences', 'functionGroups', 'sheets'].map((n) => child(root, n)).find(Boolean);
    root.insertBefore(calc, anchor?.nextSibling ?? null);
  }
  calc.setAttribute('fullCalcOnLoad', '1');
}

/** The calculation order list names cells with formulas; a stale one makes Excel "repair" the file. */
async function dropCalcChain(pkg: Package, xml: XmlTools) {
  const chain = pkg.rels.find((r) => r.type.endsWith('/calcChain'));
  if (!chain) return;
  pkg.zip.remove(chain.target);
  const strip = async (path: string, tag: string, match: (e: Element) => boolean) => {
    const text = await pkg.zip.file(path)?.async('string');
    if (!text) return;
    const doc = xml.parse(text);
    for (const e of byName(doc, tag)) if (match(e)) e.parentNode?.removeChild(e);
    writePart(pkg.zip, path, text, doc, xml);
  };
  await strip(relsPath(pkg.workbookPath), 'Relationship', (e) => e.getAttribute('Id') === chain.id);
  await strip('[Content_Types].xml', 'Override', (e) => e.getAttribute('PartName') === `/${chain.target}`);
}

/**
 * Applies `edits` to the .xlsx in `bytes`. `formulas` gives a cell's own formula as stored in
 * the original file; it is only called when a shared formula has to be split up.
 */
export async function patchXlsx(bytes: Uint8Array, edits: WorkbookEdits, formulas: () => (sheet: string, addr: string) => string | undefined, xml: XmlTools): Promise<Uint8Array> {
  if (![...edits.values()].some((m) => m.size)) return bytes;
  const pkg = await openPackage(bytes, xml);
  let lookup: ReturnType<typeof formulas> | undefined;
  let formulasChanged = false;
  for (const [sheet, cells] of edits) {
    if (!cells.size) continue;
    const path = pkg.sheets.get(sheet);
    const text = path ? await pkg.zip.file(path)?.async('string') : undefined;
    if (!path || !text) throw new Error(`sheet "${sheet}" not found`);
    const doc = xml.parse(text);
    if (patchSheet(doc, cells, (addr) => (lookup ??= formulas())(sheet, addr))) formulasChanged = true;
    writePart(pkg.zip, path, text, doc, xml);
  }
  if (formulasChanged) await dropCalcChain(pkg, xml);
  const original = (await pkg.zip.file(pkg.workbookPath)!.async('string'));
  requestRecalc(pkg.workbook);
  writePart(pkg.zip, pkg.workbookPath, original, pkg.workbook, xml);
  return pkg.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
