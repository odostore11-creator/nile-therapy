// Run with node scripts/check-excel.mjs. No network, database or patient files.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const fflate = createRequire(import.meta.url)('../public/vendor/fflate-0.8.3.js');
let file;
const link = { click() {}, remove() {} };
const ctx = vm.createContext({
  fflate, Blob, setTimeout() {}, URL: { createObjectURL(blob) { file = blob; return 'blob:test'; } },
  document: { documentElement: {}, body: { appendChild() {} }, createElement: () => link },
  today: () => '2026-05-01', isFounder: () => true,
});
for (const script of ['i18n', 'dashboard', 'excel']) {
  vm.runInContext(readFileSync(new URL('../public/' + script + '.js', import.meta.url), 'utf8'), ctx);
}
const excel = vm.runInContext('excelExport', ctx);
const sessions = [{
  session_date: '2026-05-01', session_time: '09:00', doctor_name: 'Demo', patient_name: 'تجربة, "A"',
  notes: '=1+2\n<&>', session_type: 'Home visit', duration_min: 45, price: '800.50', commission: 0,
}];
async function readSheets() {
  const parts = fflate.unzipSync(new Uint8Array(await file.arrayBuffer()));
  return Object.keys(parts).filter(p => /^xl\/worksheets\/sheet\d+\.xml$/.test(p)).sort().map(p => fflate.strFromU8(parts[p]));
}
for (const lang of ['ar','en']) {
  ctx.setLang(lang);
  excel.sessions(sessions);
  assert.equal(link.download, 'nile-therapy-sessions-2026-05-01.xlsx');
  const [sheet] = await readSheets();
  assert.ok(sheet.includes('rightToLeft="' + (lang === 'ar' ? 1 : 0) + '"'));
  assert.ok(sheet.includes(lang === 'ar' ? 'التاريخ' : 'Date'));
  assert.ok(sheet.includes('تجربة, &quot;A&quot;'));
  assert.ok(sheet.includes('=1+2\n&lt;&amp;&gt;'));
  assert.ok(!sheet.includes('<f>'));
  assert.match(sheet, /r="J2"[^>]*><v>800\.5<\/v>/);
  assert.match(sheet, /r="K2"[^>]*><v>0<\/v>/);
  assert.ok(sheet.includes('A1:L2'));
  const reportData = {
    monthName: 'May', current: 'May', previous: 'April', headline: 'Demo', newCount: 1,
    metrics: [['Sessions',1,0],['Patients',1,0]], peak: '1', prepared: 'Prepared by Demo',
    days: [{label:'1',value:1},{label:'2',value:0}], newPatients: ['=A1 & اسم'],
    areas: [{label:'A & B', value:1}],
  };
  excel.report('2026-05', [{ d: { full_name: 'Demo' }, n: 1, patients: 1, hours: 0.75, types: [1,0,0], last: '2026-05-01' }], sessions, 1, 0.75, reportData);
  const sheets = await readSheets();
  assert.equal(sheets.length, 2);
  const [overview, details] = sheets;
  assert.ok(overview.includes('Demo'));
  assert.ok(overview.includes('April'));
  assert.ok(overview.includes('<mergeCell ref="A1:H1"/>'));
  assert.ok(overview.includes('<v>0.75</v>'));
  assert.ok(details.includes('A1:I2'));
  assert.ok(!details.includes('800.5'));
  assert.ok(overview.includes('Prepared by Demo'));
  assert.ok(overview.includes('A &amp; B'));
  assert.ok(overview.includes('=A1 &amp; اسم') && !overview.includes('<f>'));
  assert.ok(!details.includes('mergeCell') && !details.includes('<drawing'));
  const parts = fflate.unzipSync(new Uint8Array(await file.arrayBuffer()));
  const styles = fflate.strFromU8(parts['xl/styles.xml']);
  const formats = [...styles.split('<cellXfs')[1].split('</cellXfs>')[0].matchAll(/<xf .*?<\/xf>/g)].map(m => m[0]);
  const rtlCell = (sheet, ref) => formats[Number(sheet.match(new RegExp('<c r="' + ref + '" s="(\\d+)"'))[1])].includes('readingOrder="2"');
  assert.equal(rtlCell(overview,'A1'),lang === 'ar');
  assert.equal(rtlCell(details,'D2'),lang === 'ar');
  assert.equal(rtlCell(details,'C2'),false);
  assert.equal(rtlCell(details,'A2'),false);
  assert.equal(rtlCell(overview,'C5'),false);
  const drawing = fflate.strFromU8(parts['xl/drawings/drawing1.xml']);
  assert.equal(drawing.match(/<xdr:twoCellAnchor /g).length,3);
  const anchors = [...drawing.matchAll(/<xdr:twoCellAnchor editAs="(\w+)">\s*<xdr:from><xdr:col>(\d+)<\/xdr:col>/g)];
  assert.deepEqual(anchors.map(m => [m[1],Number(m[2])]),
    Array(3).fill(lang === 'ar' ? ['twoCell',3] : ['oneCell',2]));
  for (const [n,col,length] of [[1,'B',2],[2,'C',3],[3,'H',1]]) {
    const chart = fflate.strFromU8(parts['xl/charts/chart' + n + '.xml']);
    const [,column,start,end] = chart.match(/<c:val>.*?!\$([A-H])\$(\d+):\$[A-H]\$(\d+)/s);
    assert.equal(column,col);
    assert.equal(Number(end)-Number(start)+1,length);
    assert.ok(overview.includes('r="' + col + start + '"'));
    assert.ok(drawing.includes('r:id="rId' + n + '"'));
  }
  excel.report('2026-05', [], [], 0, 0, {
    ...reportData, newCount:0, newPatients:[], areas:[], days:[{label:'1',value:0}], metrics:[['Sessions',0,0],['Patients',0,0]],
  });
  const empty = await readSheets();
  assert.equal(empty.length,2);
  assert.ok(empty.every(sheet => !sheet.includes('<drawing ') && !sheet.includes('NaN')));
}
ctx.isFounder = () => false;
assert.throws(() => excel.sessions(sessions), /Not allowed/);
console.log('Excel workbook checks passed in Arabic and English.');
