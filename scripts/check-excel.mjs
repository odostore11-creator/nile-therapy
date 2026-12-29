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
  return Object.keys(parts).filter(p => p.startsWith('xl/worksheets/')).sort().map(p => fflate.strFromU8(parts[p]));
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
  excel.report('2026-05', [{ d: { full_name: 'Demo' }, n: 1, patients: 1, hours: 0.75, types: [1,0,0], last: '2026-05-01' }], sessions, 1, 0.75, {
    monthName: 'May', current: 'May', previous: 'April', headline: 'Demo', newCount: 1,
    metrics: [['Sessions',1,0]], peak: '1',
  });
  const [overview, summary, details] = await readSheets();
  assert.ok(overview.includes('Demo'));
  assert.ok(overview.includes('April'));
  assert.ok(!overview.includes('mergeCell'));
  assert.ok(summary.includes('<v>0.75</v>'));
  assert.ok(details.includes('A1:I2'));
  assert.ok(!details.includes('800.5'));
}
ctx.isFounder = () => false;
assert.throws(() => excel.sessions(sessions), /Not allowed/);
console.log('Excel workbook checks passed in Arabic and English.');
