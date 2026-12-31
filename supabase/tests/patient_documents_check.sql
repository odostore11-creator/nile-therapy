-- Local fixtures only. Never insert synthetic objects directly in hosted Storage.
do $$
declare founder uuid; doc uuid; other_doc uuid; pid bigint; dst bigint; fid uuid:=gen_random_uuid();
  other_role text; uid uuid;
begin
  select id into strict founder from public.profiles where username='abdurrahman';
  select id into strict doc from public.profiles where username='dr.mona';
  select id into strict other_doc from public.profiles where username='dr.karim';
  if not exists(select from storage.buckets where id='patient-documents' and not public and file_size_limit=5242880)
    or has_table_privilege('anon','public.patient_documents','select')
    or has_column_privilege('authenticated','public.patient_documents','patient_id','update')
    or has_table_privilege('authenticated','public.patient_documents','delete')
    then raise exception 'Unsafe grants'; end if;
  insert into public.patients(full_name,created_by) values('Demo',doc) returning id into pid;
  insert into public.patients(full_name,created_by) values('Destination',other_doc) returning id into dst;
  insert into public.patient_documents(id,patient_id,title,mime,bytes,uploaded_by)
    values(fid,pid,'Test','application/pdf',120,doc);
  insert into storage.objects(bucket_id,name) values('patient-documents',fid::text);
  foreach other_role in array array['partner','tech','doctor'] loop
    uid:=gen_random_uuid();
    insert into auth.users(id) values(uid);
    insert into public.profiles(id,username,role,full_name,active)
      values(uid,'file_'||other_role,other_role,'Test',other_role<>'doctor');
    perform set_config('request.jwt.claims', json_build_object('sub',uid,'role','authenticated')::text,true);
    set local role authenticated;
    if exists(select from public.patient_documents where id=fid) then raise exception 'Other role access'; end if;
    reset role;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub',doc,'role','authenticated')::text,true);
  set local role authenticated;
  if not exists(select from public.patient_documents where id=fid) then raise exception 'Doctor lost access'; end if;
  update public.patient_documents set archived=true where id=fid;
  if found then raise exception 'Doctor archive'; end if;
  begin
    insert into storage.objects(bucket_id,name) values('patient-documents','unauthorized');
    raise exception 'Direct upload';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.patient_documents(id,patient_id,title,mime,bytes) values(gen_random_uuid(),pid,'X','image/jpeg',20);
    raise exception 'Direct insert';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',json_build_object('sub',founder,'role','authenticated')::text,true);
  if exists(select from storage.objects where bucket_id='patient-documents') then raise exception 'Direct object access'; end if;
  update public.patient_documents set archived=true where id=fid;
  if not found then raise exception 'Founder archive'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',doc,'role','authenticated')::text,true);
  if exists(select from public.patient_documents where id=fid) then raise exception 'Archive exposed'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',founder,'role','authenticated')::text,true);
  perform public.merge_patients(pid,dst);
  update public.patient_documents set archived=false where id=fid and patient_id=dst and archived;
  if not found then raise exception 'Restore after merge'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',doc,'role','authenticated')::text,true);
  if exists(select from public.patient_documents where id=fid) then raise exception 'Stale access'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',other_doc,'role','authenticated')::text,true);
  if not exists(select from public.patient_documents where id=fid) then raise exception 'New assignment'; end if;
  reset role;
  insert into auth.mfa_factors(user_id,status) values(other_doc,'verified');
  set local role authenticated;
  if exists(select from public.patient_documents where id=fid) then raise exception 'Missing MFA'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',other_doc,'role','authenticated','aal','aal2')::text,true);
  if not exists(select from public.patient_documents where id=fid) then raise exception 'Verified doctor denied'; end if;
  raise exception 'DOCUMENT CHECKS PASSED';
end $$;
