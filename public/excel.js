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
  // Report headings span explicitly merged cells for consistent centering.
  const formats = [
    [0], [0,1,2,'center'], [164,0,0,'center'], [165,0,0,'center'], [166], [4], [0,2,3], [166,2,3],
    [0,3,4,'center'], [0,2,3,'center'], [0,0,0,'center'],
    [0,2,3,'center'], [166,2,3,'center'], [0,0,0,'center'], [166,0,0,'center'],
    [9,0,0,'center'], [0,1,4,'center'], [0,0,5,'center'], [166,0,5,'center'], [164,0,5,'center'],
  ];
  // Excel treats sheet direction and cell reading order independently.
  // Append RTL formats only for the Arabic monthly workbook.
  function workbookStyles(rtl) {
    const all = rtl ? formats.concat(formats) : formats;
    return `<styleSheet xmlns="${ns}">
    <numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
      <numFmt numFmtId="165" formatCode="hh:mm"/><numFmt numFmtId="166" formatCode="0.0"/></numFmts>
    <fonts count="4"><font><sz val="11"/><name val="Arial"/></font>
      <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
      <font><b/><sz val="11"/><color rgb="FF075F57"/><name val="Arial"/></font>
      <font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts>
    <fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FF0F7068"/></patternFill></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFE0F4EF"/></patternFill></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FF0B4F5C"/></patternFill></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFF1F7F6"/></patternFill></fill></fills>
    <borders count="1"><border/></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${all.length}">${all.map(([fmt,font=0,fill=0,align='general'],i) =>
      `<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="${align}" vertical="center" wrapText="1"${i >= formats.length ? ' readingOrder="2"' : ''}/></xf>`
    ).join('')}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;
  }

  const excelDate = day => Date.parse(day + 'T00:00:00Z') / 86400000 + 25569;

  function cell(value, style, ref, rtl = false) {
    if (value == null || value === '') return `<c r="${ref}" s="${style}"/>`;
    if (style === 2 || style === 19) value = excelDate(value);
    if (style === 3) {
      const [h, m] = value.split(':').map(Number);
      value = (60 * h + m) / 1440;
    }
    if (style === 5) value = Number(value);
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw Error(t('excel.error'));
      return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
    }
    // Keep the original Unicode text intact. Latin names, URLs and numbers
    // keep their natural direction even when the sheet starts on the right.
    if (rtl && /^\P{Letter}*\p{Script=Arabic}/u.test(value)) style += formats.length;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  }

  const printSettings = `<printOptions horizontalCentered="1"/>
    <pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
    <pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>`;

  // Columns A:H form one report. Positions come from the actual section lengths.
  function monthlySheet(info, doctors, daily, types, areas) {
    const name = t('rep.title');
    const widths = [24,14,14,13,16,13,13,18];
    const lines = [], merges = [], charts = [];
    const { metrics, current, previous, headline, monthName, note, peak, newPatients } = info;
    // Row entries are [value, style, optional column span].
    function add(entries, height = 22) {
      const n = lines.length + 1;
      let i = 0;
      const cells = entries.map(([value, style, span = 1]) => {
        const ref = 'ABCDEFGH'[i] + n;
        i += span;
        if (span > 1) merges.push(`<mergeCell ref="${ref}:${'ABCDEFGH'[i-1]}${n}"/>`);
        return cell(value, style, ref, LANG === 'ar');
      });
      lines.push(`<row r="${n}" ht="${height}" customHeight="1">${cells.join('')}</row>`);
    }
    const title = (text, style = 16, height = 26) => add([[text,style,8]],height);
    const space = () => add([],7);
    title(t('rep.heading', {month:monthName}), 8, 42);
    title(info.prepared, 10);
    title(headline, 9, 30);
    add([t('rep.metric'), current, previous, t('rep.change')].map(v => [v,1,2]), 35);
    metrics.forEach(([label, now, before],i) => {
      const decimal = i === 2 || i === 4;
      const diff = now == null || before == null ? '—' : Math.round((now-before)*10)/10;
      const style = (i % 2 ? 17 : 13) + Number(decimal);
      add([[label,i%2 ? 17 : 13,2],[now ?? '—',decimal ? 12 : 11,2],[before ?? '—',style,2],[diff,style,2]]);
    });
    const people = metrics[1][1];
    const share = people ? ' · ' + t('rep.share', { n: pctOf(newPatients.length, people) }) : '';
    title(t('rep.newCount') + ' · ' + newPatients.length + share, 9);
    if (note) title(note, 10);
    space();

    title(doctors.name);
    add(doctors.headers.map(h => [h,1]), 32);
    doctors.rows.forEach((r,i) => {
      const plain = i % 2 ? 17 : 13;
      add(r.map((v,j) => [v,j === 7 ? (i % 2 ? 19 : 2) : j === 3 ? plain+1 : plain]),
        Math.max(23, Math.ceil(r[0].length / 19) * 17));
    });
    add(doctors.total.map((v,i) => [v,i === 3 ? 12 : 11]));
    title(t('rep.unique'), 10);
    space();

    add([[types.name,16,4],[areas.name,16,4]],26);
    add([[types.headers[0],1,2],[types.headers[1],1],['%',1],[areas.headers[0],1,3],[areas.headers[1],1]],26);
    const mixStart = lines.length + 1;
    for (let i=0; i<Math.max(types.rows.length,areas.rows.length); i++) {
      const type = types.rows[i], area = areas.rows[i];
      const plain = i % 2 ? 17 : 13;
      const place = area?.[0] ?? (i === 0 ? t('ov.noData') : '');
      add([[type?.[0],plain,2],[type?.[1],plain],[type?.[2],15],[place,plain,3],[area?.[1],plain]],
        Math.max(22,Math.ceil(place.length/34)*17));
    }
    space();
    title(t('rep.newList') + ' · ' + newPatients.length);
    if (!newPatients.length) title(t('ov.noData'),10);
    for (let i=0; i<newPatients.length; i+=3) {
      const names = newPatients.slice(i,i+3);
      add(names.map((v,j) => [v,i%2 ? 17 : 13,[3,2,3][j]]),
        Math.max(23,...names.map(v => Math.ceil(v.length/22)*17)));
    }
    space();

    title(daily.name);
    if (peak) title(peak,9);
    const startRow = lines.length;
    add(daily.headers.map(h => [h,1]));
    daily.rows.forEach(([date,count],i) => add([[date,i%2 ? 19 : 2],[count,i%2 ? 17 : 13]],18));
    // Native charts are stacked next to the date/count columns.
    function plot(source, first, columns, offset, height) {
      if (!source.chart) return;
      const top = startRow + offset;
      charts.push({ ...source, sheetName:name, first, columns, top, bottom:top+height });
    }
    plot(daily,startRow+2,'AB',0,11);
    plot(types,mixStart,'AC',11,9);
    plot(areas,mixStart,'EH',20,11);
    const last = Math.max(lines.length,...charts.map(c => c.bottom));
    while (lines.length < last) add([],18);
    space();
    title(t('rep.footer'),9,28);
    const sheetXml = `<worksheet xmlns="${ns}">
      <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
      <sheetViews><sheetView showGridLines="0" workbookViewId="0" rightToLeft="${LANG === 'ar' ? 1 : 0}">
        <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
      </sheetView></sheetViews>
      <cols>${widths.map((w,i) => `<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols>
      <sheetData>${lines.join('')}</sheetData>
      <mergeCells count="${merges.length}">${merges.join('')}</mergeCells>
      ${printSettings.replace('landscape','portrait')}
      ${charts.length ? `<drawing xmlns:r="${rel}" r:id="rId1"/>` : ''}
    </worksheet>`;
    return {name, sheetXml, charts};
  }

  function worksheet({ headers, widths, formats, rows }, rtl) {
    const col = i => String.fromCharCode(65 + i); // both layouts have fewer than 26 columns
    const row = (values, n, styles) => `<row r="${n}"${n === 1 ? ' ht="30" customHeight="1"' : ''}>${values.map((v,i) =>
      cell(v, styles[i] || 0, col(i) + n, rtl)).join('')}</row>`;
    return `<worksheet xmlns="${ns}">
      <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
      <sheetViews><sheetView workbookViewId="0" rightToLeft="${LANG === 'ar' ? 1 : 0}">
        <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
      </sheetView></sheetViews>
      <cols>${widths.slice(0,headers.length).map((w,i) => `<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols>
      <sheetData>${row(headers,1,headers.map(() => 1))}
        ${rows.map((r,i) => row(r,i+2,formats)).join('')}
      </sheetData>
      ${rows.length ? `<autoFilter ref="A1:${col(headers.length-1)}${rows.length+1}"/>` : ''}
      ${printSettings}
    </worksheet>`;
  }

  // Each chart sits beside the underlying table. Keep cached values for readers
  // that display a chart before resolving references to the worksheet.
  const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006';
  function drawing(charts) {
    // Leave C clear in RTL so chart rounding cannot hide session counts in B.
    const rtl = LANG === 'ar';
    const anchor = (col, row) => `<xdr:col>${col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff>`;
    return `<xdr:wsDr xmlns:xdr="${drawingNs}/spreadsheetDrawing" xmlns:a="${drawingNs}/main">
      ${charts.map((c,i) => `<xdr:twoCellAnchor editAs="${rtl ? 'twoCell' : 'oneCell'}">
        <xdr:from>${anchor(rtl ? 3 : 2, c.top)}</xdr:from><xdr:to>${anchor(8, c.bottom)}</xdr:to>
        <xdr:graphicFrame macro="">
          <xdr:nvGraphicFramePr><xdr:cNvPr id="${i+2}" name="${xml(c.name)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
          <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
          <a:graphic><a:graphicData uri="${drawingNs}/chart">
            <c:chart xmlns:c="${drawingNs}/chart" xmlns:r="${rel}" r:id="rId${i+1}"/>
          </a:graphicData></a:graphic>
        </xdr:graphicFrame><xdr:clientData/>
      </xdr:twoCellAnchor>`).join('')}</xdr:wsDr>`;
  }

  function chartXml({ name, rows, chart, sheetName, columns, first }) {
    const daily = chart === 'daily';
    const series = (column, numeric, format = '0') => {
      const kind = numeric ? 'num' : 'str';
      const letter = columns[column];
      const ref = `'${sheetName.replace(/'/g, "''")}'!$${letter}$${first}:$${letter}$${first+rows.length-1}`;
      const points = rows.map((r,i) => {
        const v = daily && column === 0 ? excelDate(r[0]) : r[column];
        return `<c:pt idx="${i}"><c:v>${xml(v)}</c:v></c:pt>`;
      }).join('');
      return `<c:${kind}Ref><c:f>${xml(ref)}</c:f><c:${kind}Cache>
        ${numeric ? `<c:formatCode>${format}</c:formatCode>` : ''}
        <c:ptCount val="${rows.length}"/>${points}</c:${kind}Cache></c:${kind}Ref>`;
    };
    return `<c:chartSpace xmlns:c="${drawingNs}/chart" xmlns:a="${drawingNs}/main">
      <c:lang val="${LANG === 'ar' ? 'ar-EG' : 'en-GB'}"/><c:chart>
      <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="ctr" rtl="${LANG === 'ar' ? 1 : 0}"/>
        <a:r><a:rPr sz="1400" b="1"/><a:t>${xml(name)}</a:t></a:r>
      </a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
      <c:plotArea><c:layout/><c:barChart>
        <c:barDir val="${daily ? 'col' : 'bar'}"/><c:grouping val="clustered"/>
        <c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>${xml(t('rep.sessions'))}</c:v></c:tx>
          <c:spPr><a:solidFill><a:srgbClr val="0F7D74"/></a:solidFill></c:spPr>
          <c:cat>${series(0,daily,'dd')}</c:cat><c:val>${series(1,true)}</c:val>
        </c:ser>
        ${daily ? '' : '<c:dLbls><c:dLblPos val="outEnd"/><c:showVal val="1"/></c:dLbls>'}
        <c:gapWidth val="55"/><c:axId val="1"/><c:axId val="2"/>
      </c:barChart>
      <c:catAx><c:axId val="1"/><c:scaling><c:orientation val="${daily ? 'minMax' : 'maxMin'}"/></c:scaling>
        <c:axPos val="${daily ? 'b' : 'l'}"/>${daily ? '<c:numFmt formatCode="dd" sourceLinked="0"/>' : ''}
        <c:crossAx val="2"/><c:crosses val="autoZero"/><c:lblAlgn val="ctr"/>
      </c:catAx>
      <c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/></c:scaling>
        <c:axPos val="${daily ? 'l' : 'b'}"/><c:majorGridlines/><c:numFmt formatCode="0" sourceLinked="0"/>
        <c:crossAx val="1"/><c:crosses val="${daily ? 'autoZero' : 'max'}"/><c:crossBetween val="between"/>
        ${Math.max(...rows.map(r => r[1])) < 6 ? '<c:majorUnit val="1"/>' : ''}
      </c:valAx></c:plotArea><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`;
  }

  function download(name, sheets) {
    if (!isFounder()) throw Error(t('err.notAllowed'));
    const relationships = entries => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map(([type,target],i) =>
      `<Relationship Id="rId${i+1}" Type="${rel}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
    const paths = sheets.map((_,i) => `worksheets/sheet${i+1}.xml`);
    const charts = sheets[0].charts || [];
    const arabicReport = LANG === 'ar' && !!sheets[0].sheetXml;
    const files = {
      '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
        <Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/>
        ${paths.map(p => `<Override PartName="/xl/${p}" ContentType="${mime}.worksheet+xml"/>`).join('')}
        ${charts.length ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}
        ${charts.map((_,i) => `<Override PartName="/xl/charts/chart${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join('')}</Types>`,
      '_rels/.rels': relationships([['officeDocument','xl/workbook.xml']]),
      'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${sheets.map((s,i) =>
        `<sheet name="${xml(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': relationships([...paths.map(p => ['worksheet',p]), ['styles','styles.xml']]),
      'xl/styles.xml': workbookStyles(arabicReport),
    };
    sheets.forEach((s,i) => { files['xl/' + paths[i]] = s.sheetXml || worksheet(s, arabicReport); });
    if (charts.length) {
      files['xl/worksheets/_rels/sheet1.xml.rels'] = relationships([['drawing','../drawings/drawing1.xml']]);
      files['xl/drawings/drawing1.xml'] = drawing(charts);
      files['xl/drawings/_rels/drawing1.xml.rels'] = relationships(charts.map((_,i) => ['chart',`../charts/chart${i+1}.xml`]));
      charts.forEach((chart,i) => { files[`xl/charts/chart${i+1}.xml`] = chartXml(chart); });
    }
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
      rows: rows.map(r => [r.d.active === false ? r.d.full_name + ' · ' + t('doctors.inactive') : r.d.full_name,
        r.n, r.patients, r.hours, ...r.types, r.last]),
      total: [t('rep.total'), sessions.length, patientCount, hours, ...TYPE_ORDER.map(k => sessions.filter(s => s.session_type === k).length), ''],
    };
    const counts = TYPE_ORDER.map((key,i) => [label(key), summary.total[4+i]]);
    const other = sessions.length - counts.reduce((sum, [,n]) => sum + n, 0);
    if (other) counts.push([t('ov.other'), other]);
    const daily = {
      name: t('rep.daily'), headers: [t('th.date'), t('rep.sessions')], widths: [18,18], formats: [2,13],
      rows: reportData.days.map(d => [ym + '-' + d.label.padStart(2,'0'), d.value]),
      chart: sessions.length ? 'daily' : null,
    };
    const types = {
      name: t('ov.types'), headers: [t('th.type'), t('rep.sessions'), '%'], widths: [24,16,14], formats: [0,13,15],
      rows: counts.map(([type,n]) => [type, n, sessions.length ? n / sessions.length : 0]),
      chart: sessions.length ? 'types' : null,
    };
    const areas = {
      name: t('ov.areas'), headers: [t('th.location'), t('rep.sessions')], widths: [32,18], formats: [0,13],
      rows: reportData.areas.map(a => [a.label, a.value]), chart: reportData.areas.length ? 'areas' : null,
    };
    const monthly = monthlySheet(reportData, summary, daily, types, areas);
    download('nile-therapy-report-' + ym, [monthly, detail(sessions, false)]);
  }

  function template(headers, types, help) {
    const widths = [31,30,24,19,19,29,17,17,19,38,22];
    const rows = Array.from({length:200},()=>headers.map(()=>''));
    const sheetXml = worksheet({headers,widths,formats:[0,0,2,3,0,0,0,0,0,0,0],rows},false)
      .replace(printSettings, '<dataValidations count="1"><dataValidation type="list" showErrorMessage="1" sqref="E2:E201"><formula1>"'+xml(types.join(','))+'"</formula1></dataValidation></dataValidations>'+printSettings);
    download('Nile-Sessions-'+LANG,[{name:t('sessions.title'),sheetXml},
      {name:t('batch.guide'),headers:[t('batch.guide')],formats:[0],widths:[112],rows:help.map(line=>[line])}]);
  }
  function partner(rows) {
    download('Nile-partner-sessions-'+today(),[detail(rows,true)]);
  }
  return { partner, template, sessions: rows => download('nile-therapy-sessions-' + today(), [detail(rows, true)]), report };
})();
