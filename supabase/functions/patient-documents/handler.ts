import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.118.0';

import { validWorkbook } from './workbook.ts';
const excel='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const limit = 5 * 1024 * 1024;
const magic: Record<string,number[]> = {
  'application/pdf':[37,80,68,70,45],
  'image/jpeg':[255,216,255],
  'image/png':[137,80,78,71,13,10,26,10],
};

export async function documents(req: Request, admin: SupabaseClient,
  asUser: (req:Request)=>SupabaseClient, token: string, cors: Record<string,string>) {
  const headers = { ...cors, 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff' };
  const fail = (status:number) => Response.json({error:'Document request failed'}, {status,headers});
  if (req.method==='OPTIONS') return new Response('ok',{headers});
  if (req.method!=='POST') return fail(405);
  if (!token || token.startsWith('sb_')) return fail(401);
  try {
    const login = await admin.auth.getUser(token);
    if (login.error || !login.data.user) return fail(login.error && ![401,403].includes(login.error.status ?? 0) ? 503 : 401);
    const user = asUser(req);
    const length = Number(req.headers.get('content-length'));
    if (length>limit+16384) return fail(413);
    // Bound streamed bodies as well as requests with Content-Length.
    const reader=req.body?.getReader();
    if (!reader) return fail(400);
    const parts:Uint8Array<ArrayBuffer>[]=[];
    let size=0;
    while (true) {
      const {value,done}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>limit+16384) { await reader.cancel(); return fail(413); }
      parts.push(new Uint8Array(value));
    }
    const form=await new Response(new Blob(parts),{headers:{'Content-Type':req.headers.get('content-type')||''}})
      .formData().catch(()=>null);
    if (!form) return fail(400);
    const pid=Number(form.get('patient'));
    if (!Number.isSafeInteger(pid) || pid<1) return fail(400);
    const bucket=admin.storage.from('patient-documents');
    if (form.get('action')==='download') {
      const id=String(form.get('id'));
      if (!/^[0-9a-f-]{36}$/.test(id)) return fail(400);
      // RLS checks this patient, current assignment, archive state and MFA.
      const doc=await user.from('patient_documents').select('id').eq('id',id).eq('patient_id',pid).maybeSingle();
      if (doc.error) return fail(503);
      if (!doc.data) return fail(403);
      const file=await bucket.download(doc.data.id);
      if (file.error || !file.data) return fail(503);
      return new Response(file.data,{headers:{...headers,'Content-Type':'application/octet-stream',
        'Content-Disposition':'attachment'}});
    }
    if (form.get('action')!=='upload') return fail(400);
    const file=form.get('file'), title=form.get('title');
    if (!(file instanceof File) || !file.size || file.size>limit || typeof title!=='string' ||
        !title.trim() || title.length>100 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(title)) return fail(400);
    const sig=magic[file.type];
    const head=new Uint8Array(await file.slice(0,8).arrayBuffer());
    if (file.type===excel) {
      if (!/\.xlsx$/i.test(file.name) || !validWorkbook(new Uint8Array(await file.arrayBuffer()))) return fail(415);
    } else if (!Array.isArray(sig) || !sig.every((b,i)=>head[i]===b)) return fail(415);
    const patient=await user.from('patients').select('id').eq('id',pid).maybeSingle();
    if (patient.error) return fail(503);
    if (!patient.data) return fail(403);
    const id=crypto.randomUUID();
    const upload=await bucket.upload(id,file,{contentType:file.type,cacheControl:'0',upsert:false});
    if (upload.error) return fail(503);
    const saved=await admin.from('patient_documents').insert({id,patient_id:pid,title:title.trim(),
      mime:file.type,bytes:file.size,uploaded_by:login.data.user.id});
    if (saved.error) {
      // A transport failure may have occurred after commit. Never remove a linked object.
      const linked=await admin.from('patient_documents').select('id').eq('id',id).maybeSingle();
      if (!linked.error && !linked.data) await bucket.remove([id]);
      if (!linked.data) return fail(503);
    }
    return Response.json({id},{headers});
  } catch { return fail(503); }
}
