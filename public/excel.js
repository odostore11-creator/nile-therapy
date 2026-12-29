'use strict';

// Founder-only XLSX downloads. Package the workbook locally with fflate (MIT).
// Text is always an inline string, never a formula or an external link.
const excelExport = (() => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const xml = value => String(value)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .replace(/_x([a-f0-9]{4})_/gi, '_x005F_x$1_')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // The first eight formats are shared by the doctor and session tables.
  // centerContinuous spans adjacent empty cells without merging them.
  const formats = [
    [0], [0,1,2,'center'], [164,0,0,'center'], [165,0,0,'center'], [166], [4], [0,2,3], [166,2,3],
    [0,3,2,'centerContinuous'], [0,2,3,'centerContinuous'], [0,0,0,'centerContinuous'],
    [0,2,3,'center'], [166,2,3,'center'], [0,0,0,'center'], [166,0,0,'center'],
  ];
  const styles = `<styleSheet xmlns="${ns}">
    <numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
      <numFmt numFmtId="165" formatCode="hh:mm"/><numFmt numFmtId="166" formatCode="0.0"/></numFmts>
    <fonts count="4"><font><sz val="11"/><name val="Arial"/></font>
      <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
      <font><b/><sz val="11"/><color rgb="FF075F57"/><name val="Arial"/></font>
      <font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts>
    <fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FF0F7068"/></patternFill></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFE0F4EF"/></patternFill></fill></fills>
    <borders count="1"><border/></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${formats.length}">${formats.map(([fmt,font=0,fill=0,align='general']) =>
      `<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="${align}" vertical="center" wrapText="${align === 'centerContinuous' ? 0 : 1}"/></xf>`
    ).join('')}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;

  function cell(value, style, ref) {
    if (value == null || value === '') return `<c r="${ref}" s="${style}"/>`;
    if (style === 2) value = Date.parse(value + 'T00:00:00Z') / 86400000 + 25569;
    if (style === 3) {
      const [h, m] = value.split(':').map(Number);
      value = (60 * h + m) / 1440;
    }
    if (style === 5) value = Number(value);
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw Error(t('excel.error'));
      return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
    }
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  }

  const printSettings = `<printOptions horizontalCentered="1"/>
    <pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
    <pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>`;

  function overviewSheet(report) {
    const { metrics, current, previous, headline, monthName, newCount, note, peak } = report;
    const lines = [];
    function add(values, styles, height = 27) {
      const n = lines.length + 1;
      lines.push(`<row r="${n}" ht="${height}" customHeight="1">${values.map((value,i) =>
        cell(value, styles[i], 'ABCD'[i] + n)).join('')}</row>`);
    }
    const title = (text, style, height) => add([text,null,null,null], Array(4).fill(style), height);
    title(t('rep.heading', {month:monthName}), 8, 46);
    title(headline, 9, 33);
    add([t('rep.metric'), current, previous, t('rep.change')], [1,1,1,1], 40);
    metrics.forEach(([name, now, before],i) => {
      const decimal = i === 2 || i === 4;
      const diff = now == null || before == null ? '—' : Math.round((now-before)*10)/10;
      add([name,now ?? '—',before ?? '—',diff], [0,decimal ? 12 : 11,decimal ? 14 : 13,decimal ? 14 : 13]);
    });
    title(t('rep.newCount') + ' · ' + newCount, 9);
    if (peak) title(peak, 10);
    if (note) title(note, 10);
    title(t('rep.unique'), 10);
    title(t('rep.footer'), 9);
    return `<worksheet xmlns="${ns}">
      <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
      <sheetViews><sheetView showGridLines="0" workbookViewId="0" rightToLeft="${LANG === 'ar' ? 1 : 0}"/></sheetViews>
      <cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="3" width="29" customWidth="1"/><col min="4" max="4" width="18" customWidth="1"/></cols>
      <sheetData>${lines.join('')}</sheetData>${printSettings}
    </worksheet>`;
  }

  function worksheet({ headers, widths, formats, rows, total, overview }) {
    if (overview) return overviewSheet(overview);
    const col = i => String.fromCharCode(65 + i); // both layouts have fewer than 26 columns
    const row = (values, n, styles) => `<row r="${n}"${n === 1 ? ' ht="30" customHeight="1"' : ''}>${values.map((v,i) =>
      cell(v, styles[i] || 0, col(i) + n)).join('')}</row>`;
    return `<worksheet xmlns="${ns}">
      <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
      <sheetViews><sheetView workbookViewId="0" rightToLeft="${LANG === 'ar' ? 1 : 0}">
        <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
      </sheetView></sheetViews>
      <cols>${widths.slice(0,headers.length).map((w,i) => `<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols>
      <sheetData>${row(headers,1,headers.map(() => 1))}
        ${rows.map((r,i) => row(r,i+2,formats)).join('')}
        ${total ? row(total,rows.length+2,total.map((_,i) => i === 3 ? 7 : 6)) : ''}
      </sheetData>
      ${rows.length && !total ? `<autoFilter ref="A1:${col(headers.length-1)}${rows.length+1}"/>` : ''}
      ${printSettings}
    </worksheet>`;
  }

  function download(name, sheets) {
    if (!isFounder()) throw Error(t('err.notAllowed'));
    const relationships = entries => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map(([type,target],i) =>
      `<Relationship Id="rId${i+1}" Type="${rel}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
    const paths = sheets.map((_,i) => `worksheets/sheet${i+1}.xml`);
    const files = {
      '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
        <Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/>
        ${paths.map(p => `<Override PartName="/xl/${p}" ContentType="${mime}.worksheet+xml"/>`).join('')}</Types>`,
      '_rels/.rels': relationships([['officeDocument','xl/workbook.xml']]),
      'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${sheets.map((s,i) =>
        `<sheet name="${xml(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': relationships([...paths.map(p => ['worksheet',p]), ['styles','styles.xml']]),
      'xl/styles.xml': styles,
    };
    sheets.forEach((s,i) => { files['xl/' + paths[i]] = worksheet(s); });
    for (const path in files) files[path] = fflate.strToU8(files[path]);
    const blob = new Blob([fflate.zipSync(files, { level: 3 })], { type: mime + '.sheet' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name + '.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  const label = v => STRINGS.en['type.' + v] ? t('type.' + v) : v;
  function detail(sessions, includeFees) {
    return {
      name: t('sessions.title'),
      headers: [t('th.date'), t('form.time'), t('th.doctor'), t('th.patient'), t('th.type'), t('th.location'),
        t('form.mapLink'), t('form.minutes'), t('th.notes'), ...(includeFees ? [t('fee.price'), t('fee.commission'), t('excel.created')] : [])],
      widths: [16,12,27,27,20,32,40,17,48,21,22,34],
      formats: [2,3,0,0,0,0,0,0,0,5,5,0],
      rows: sessions.map(s => [s.session_date, s.session_time, s.doctor_name, s.patient_name, label(s.session_type),
        s.location, s.location_url, s.duration_min, s.notes, ...(includeFees ? [s.price, s.commission, s.created_at] : [])]),
    };
  }

  function report(ym, rows, sessions, patientCount, hours, reportData) {
    const summary = {
      name: t('rep.byDoctor'),
      headers: [t('th.doctor'), t('rep.sessions'), t('rep.patients'), t('rep.hours'), ...TYPE_ORDER.map(label), t('profile.last')],
      widths: [30,16,18,14,18,15,15,20],
      formats: [0,0,0,4,0,0,0,2],
      rows: rows.map(r => [r.d.full_name, r.n, r.patients, r.hours, ...r.types, r.last]),
      total: [t('rep.total'), sessions.length, patientCount, hours, ...TYPE_ORDER.map(k => sessions.filter(s => s.session_type === k).length), ''],
    };
    download('nile-therapy-report-' + ym, [
      { name: t('rep.overview') + ' ' + ym, overview: reportData }, summary, detail(sessions, false),
    ]);
  }

  return { sessions: rows => download('nile-therapy-sessions-' + today(), [detail(rows, true)]), report };
})();
