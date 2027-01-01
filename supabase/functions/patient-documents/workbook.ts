import { inflateRawSync } from 'node:zlib';

// Check the ZIP directory and workbook parts, not just PK or the MIME supplied by the browser.
// No extraction to disk and no execution of spreadsheet contents.
export function validWorkbook(bytes: Uint8Array): boolean {
  try {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const u16=(p:number)=>view.getUint16(p,true), u32=(p:number)=>view.getUint32(p,true);
    const text=new TextDecoder('utf-8',{fatal:true});
    let end=bytes.length-22;
    while(end>=0 && end>bytes.length-65558 && u32(end)!==0x06054b50) end--;
    if(end<0 || u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length ||
      u32(end+4)!==0 || u16(end+10)>2048 || u32(0)!==0x04034b50) return false;
    let p=u32(end+16), total=0;
    const names=new Set<string>();
    for(let i=0;i<u16(end+10);i++){
      if(u32(p)!==0x02014b50 || u16(p+8)&1) return false;
      const off=u32(p+42), method=u16(p+10), size=u32(p+24), length=u32(p+20);
      const name=text.decode(bytes.subarray(p+46,p+46+u16(p+28)));
      if(names.has(name) || /vbaProject|macrosheets|activex|embeddings|\\|\.\./i.test(name) ||
         u32(off)!==0x04034b50 || u16(off+8)!==method || ![0,8].includes(method) ||
         text.decode(bytes.subarray(off+30,off+30+u16(off+26)))!==name) return false;
      names.add(name);
      const start=off+30+u16(off+26)+u16(off+28);
      total+=size;
      if(total>64*1024*1024 || start+length>u32(end+16)) return false;
      if(name==='[Content_Types].xml' || name==='xl/workbook.xml'){
        const raw=bytes.subarray(start,start+length);
        const data=method===0?raw:inflateRawSync(raw,{maxOutputLength:1048576});
        if(data.length!==size) return false;
        const xml=text.decode(data);
        if(name==='xl/workbook.xml' ? !/<(?:\w+:)?workbook[\s>]/.test(xml) :
          !xml.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml') ||
          /macroEnabled|vbaProject|macrosheet/i.test(xml)) return false;
      }
      p+=46+u16(p+28)+u16(p+30)+u16(p+32);
    }
    return p===end && names.has('[Content_Types].xml') && names.has('xl/workbook.xml') &&
      [...names].some(n=>/^xl\/worksheets\/[^/]+\.xml$/.test(n));
  } catch { return false; }
}
