import { createClient } from 'npm:@supabase/supabase-js@2.118.0';
import { documents } from './handler.ts';

// Exercise the SDK's real multipart handling with in-memory service responses.
Deno.test('Patient document authorization, validation, storage failure and download', async () => {
  const uuid='00000000-0000-4000-8000-000000000001';
  let allowed=true, failed=false, uploaded=0, removed=0, downloads=0, stored='';
  const client=(service:boolean)=>createClient('https://example.invalid', 'dummy', {
    auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(input,init)=>{
      const url=new URL(String(input));
      const path=url.pathname;
      if (path==='/auth/v1/user' && service) return Response.json({id:uuid});
      if (path.startsWith('/rest/v1/')) {
        if (init?.method==='POST' && service) {
          const record=JSON.parse(String(init.body));
          if (record.id!==stored || record.patient_id!==7 || record.uploaded_by!==uuid || record.title!=='تقرير') return new Response(null,{status:400});
          return failed ? Response.json({message:'failed'},{status:400}) : new Response(null,{status:201});
        }
        if (service) return Response.json([]);
        const isPatient=path.endsWith('/patients');
        const matches=url.searchParams.get(isPatient?'id':'patient_id')==='eq.7'
          && (isPatient || url.searchParams.get('id')==='eq.'+stored);
        return Response.json(matches && allowed ? [{id:isPatient?7:stored}] : []);
      }
      if (service && path.startsWith('/storage/v1/object/patient-documents')) {
        if (init?.method==='POST') {
          uploaded++;stored=path.split('/').pop()!;
          return Response.json({Key:stored});
        }
        if (init?.method==='DELETE') { removed++; return Response.json([]); }
        downloads++;return new Response('%PDF-demo');
      }
      return new Response(null,{status:500});
    }}
  });
  const admin=client(true), user=client(false);
  async function request(status:number, action:string, file?:File, pid=7, token='demo') {
    const form=new FormData();
    form.set('action',action);form.set('patient',String(pid));form.set('title','تقرير');
    if(file) form.set('file',file);
    else form.set('id',stored);
    const req=new Request('https://example.invalid',{method:'POST',body:form});
    const res=await documents(req,admin,()=>user,token,{});
    if (res.status!==status || !res.headers.get('cache-control')?.includes('no-store')) {
      throw Error(action+' expected '+status+' got '+res.status);
    }
    return res;
  }
  const pdf=(content:string)=>new File([content],'sample.pdf',{type:'application/pdf'});
  const good=pdf('%PDF-demo');
  await request(401,'upload',good,7,'');
  await request(415,'upload',pdf('not a pdf'));
  await request(413,'upload',pdf('x'.repeat(5300000)));
  await request(403,'upload',good,8);
  await request(200,'upload',good);
  if(!/^[a-f0-9-]{36}$/.test(stored)) throw Error('Storage key');
  await request(403,'download',undefined,8);
  allowed=false;
  await request(403,'download');
  allowed=true;
  const response=await request(200,'download');
  if(await response.text()!=='%PDF-demo' || response.headers.get('content-type')!=='application/octet-stream') throw Error('Wrong file');
  failed=true;
  await request(503,'upload',good);
  if(uploaded!==2 || downloads!==1 || removed!==1) throw Error('Transfer counts '+[uploaded,downloads,removed]);
  failed=false;
  const type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  await request(415,'upload',new File(['PK\x03\x04invalid'],'test.xlsx',{type}));
  await request(415,'upload',new File(['PK'],'test.xlsm',{type}));
  // Run with --allow-read on a local demo workbook when checking a template round trip.
  for(const path of Deno.args){
    const file=new File([await Deno.readFile(path)],'مصنف.xlsx',{type});
    await request(403,'upload',file,8);
    await request(200,'upload',file);
  }
});
