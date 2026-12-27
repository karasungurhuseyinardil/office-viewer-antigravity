import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { type CellEdit, patchXlsx, readLocks, storedFormula, type XmlTools } from '../shared/xlsxPatch';

const xml: XmlTools = {
  parse: (s) => new DOMParser().parseFromString(s, 'application/xml') as unknown as Document,
  serialize: (d) => new XMLSerializer().serializeToString(d as never),
};
const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const SHEET = `${HEAD}<worksheet ${MAIN}><dimension ref="A1:C4"/><cols><col min="1" max="1" width="40" customWidth="1"/></cols><sheetData>
<row r="1" spans="1:3"><c r="A1" s="1" t="inlineStr"><is><t>Ad</t></is></c><c r="C1"><v>5</v></c></row>
<row r="2"><c r="A2"><v>1</v></c><c r="B2"><f t="shared" ref="B2:B4" si="0">A2*2</f><v>2</v></c></row>
<row r="3"><c r="A3"><v>2</v></c><c r="B3"><f t="shared" si="0"/><v>4</v></c></row>
<row r="4"><c r="A4"><v>3</v></c><c r="B4"><f t="shared" si="0"/><v>6</v></c></row>
</sheetData><conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>1</formula></cfRule></conditionalFormatting></worksheet>`;

async function book(sheet = SHEET, extra: Record<string, string> = {}): Promise<Uint8Array> {
  const z = new JSZip();
  const files: Record<string, string> = {
    '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>`,
    '_rels/.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${HEAD}<workbook ${MAIN}><sheets><sheet name="Satış &amp; Kâr" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="x">1</definedName></definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/calcChain" Target="calcChain.xml"/></Relationships>`,
    'xl/calcChain.xml': `${HEAD}<calcChain ${MAIN}><c r="B2" i="1"/></calcChain>`,
    'xl/styles.xml': `${HEAD}<styleSheet ${MAIN}><!-- kept --></styleSheet>`,
    'xl/charts/chart1.xml': '<c/>',
    'xl/worksheets/sheet1.xml': sheet,
    ...extra,
  };
  for (const [k, v] of Object.entries(files)) z.file(k, v);
  return z.generateAsync({ type: 'uint8array' });
}

const NAME = 'Satış & Kâr';
const formulas = (b: Uint8Array) => () => {
  const wb = XLSX.read(b, { type: 'array', cellFormula: true, xlfn: true });
  return (s: string, a: string) => wb.Sheets[s]?.[a]?.f as string | undefined;
};
async function patch(b: Uint8Array, edits: Record<string, CellEdit>) {
  const out = await patchXlsx(b, new Map([[NAME, new Map(Object.entries(edits))]]), formulas(b), xml);
  const zip = await JSZip.loadAsync(out);
  const read = async (p: string) => (await zip.file(p)?.async('string')) ?? '';
  return { out, zip, read, sheet: await read('xl/worksheets/sheet1.xml') };
}

test('everything but the edited cell is untouched', async () => {
  const b = await book();
  const { zip, read, sheet } = await patch(b, { C1: { t: 'n', v: 7.5 } });
  const before = await JSZip.loadAsync(b);
  for (const path of Object.keys(before.files)) {
    if (/sheet1\.xml$|xl\/workbook\.xml$/.test(path) || before.files[path].dir) continue;
    assert.deepEqual(await zip.file(path)?.async('uint8array'), await before.file(path)!.async('uint8array'), path);
  }
  assert.equal(sheet, SHEET.replace('<c r="C1"><v>5</v></c>', '<c r="C1"><v>7.5</v></c>'));
  assert.match(await read('xl/workbook.xml'), /<\/definedNames><calcPr[^>]*fullCalcOnLoad="1"/);
});

test('style survives a new value, text is stored safely', async () => {
  const { sheet, out } = await patch(await book(), { A1: { t: 's', v: ' 007 <ş> & \u0001' } });
  assert.match(sheet, /<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve"> 007 &lt;ş(>|&gt;) &amp; <\/t><\/is><\/c>/);
  assert.equal(XLSX.read(out, { type: 'array' }).Sheets[NAME].A1.v, ' 007 <ş> & ');
});

test('new cells go in order, also into new rows', async () => {
  const { sheet } = await patch(await book(), { B1: { t: 'b', v: true }, D9: { t: 'n', v: 1 }, A6: { t: 'n', v: 2 }, Z99: { t: 'clear' } });
  const order = [...sheet.matchAll(/<c [^>]*r="([A-Z]+\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['A1', 'B1', 'C1', 'A2', 'B2', 'A3', 'B3', 'A4', 'B4', 'A6', 'D9']);
  assert.match(sheet, /<dimension ref="A1:D9"\/>/);
});

test('replacing a shared formula keeps its followers', async () => {
  const { sheet, zip, read } = await patch(await book(), { B2: { t: 'n', v: 9 } });
  assert.match(sheet, /<c r="B2"><v>9<\/v><\/c>/);
  assert.match(sheet, /<c r="B3"><f>A3\*2<\/f>/);
  assert.match(sheet, /<c r="B4"><f>A4\*2<\/f>/);
  assert.equal(zip.file('xl/calcChain.xml'), null);
  assert.doesNotMatch((await read('[Content_Types].xml')) + (await read('xl/_rels/workbook.xml.rels')), /calcChain/);
});

test('rows and cells without addresses are counted', async () => {
  const sheet = SHEET.replace(/ r="[A-C]?\d"/g, '').replace('<c><v>5</v></c>', '<c r="C1"><v>5</v></c>');
  const { out } = await patch(await book(sheet), { A3: { t: 'n', v: 20 }, C2: { t: 'n', v: 30 } });
  const ws = XLSX.read(out, { type: 'array' }).Sheets[NAME];
  assert.deepEqual([ws.A2.v, ws.C2.v, ws.A3.v, ws.A4.v], [1, 30, 20, 3]);
});

test('array formulas and table headings are locked', async () => {
  const sheet = SHEET.replace('<c r="C1"><v>5</v></c>', '<c r="C1"><f t="array" ref="C1:C3">A2:A4</f><v>5</v></c>');
  const b = await book(sheet, {
    'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/table" Target="../tables/table1.xml"/></Relationships>`,
    'xl/tables/table1.xml': `<table ${MAIN} id="1" name="T" ref="A1:B4" totalsRowCount="1"/>`,
  });
  assert.deepEqual((await readLocks(b, xml)).get(NAME), { arrays: [{ r1: 0, c1: 2, r2: 2, c2: 2 }], tables: [{ r1: 0, c1: 0, r2: 0, c2: 1 }, { r1: 3, c1: 0, r2: 3, c2: 1 }] });
  await assert.rejects(patch(b, { C1: { t: 'n', v: 1 } }), /array formula/);
});

test('newer functions get the prefix Excel expects', () => {
  assert.equal(storedFormula('IFS(A1>1,"IFS(x)",TRUE,sort(B1:B3))'), '_xlfn.IFS(A1>1,"IFS(x)",TRUE,_xlfn._xlws.SORT(B1:B3))');
  assert.equal(storedFormula('_xlfn.XLOOKUP(1,A:A,B:B)+SUMIFS(A:A,B:B,1)'), '_xlfn.XLOOKUP(1,A:A,B:B)+SUMIFS(A:A,B:B,1)');
});
