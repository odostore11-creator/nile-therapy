-- Synthetic users only. Roll back every message and attachment.
do $$
declare f uuid; doc uuid; other_doc uuid; tech uuid:=gen_random_uuid(); partner uuid:=gen_random_uuid();
  ref uuid:=gen_random_uuid(); m public.messages; copy public.messages; payload text:=encode(convert_to('hello','UTF8'),'base64');
begin
  select id into strict f from public.profiles where username='abdurrahman';
  select id into strict doc from public.profiles where username='dr.mona';
  select id into strict other_doc from public.profiles where username='dr.karim';
  insert into auth.users(id) values(tech),(partner);
  insert into public.profiles(id,username,role,full_name) values(tech,'filetech','tech','Demo'),(partner,'filepartner','partner','Demo');
  if has_table_privilege('authenticated','private.message_files','SELECT')
    or has_function_privilege('anon','public.download_message_file(bigint)','EXECUTE')
    or has_function_privilege('anon','public.send_message_file(uuid,text,text,text,uuid)','EXECUTE')
    then raise exception 'unsafe grants'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',f,'role','authenticated')::text,true);
  set local role authenticated;
  m:=public.send_message_file(doc,'','ملاحظات.txt',payload,ref);
  copy:=public.send_message_file(doc,'','ملاحظات.txt',payload,ref);
  if m.id<>copy.id or m.file_bytes<>5 or public.download_message_file(m.id)<>payload then raise exception 'retry'; end if;
  begin
    perform public.send_message_file(doc,'','bad.pdf',payload,gen_random_uuid());
    raise exception 'invalid file accepted';
  exception when others then if sqlerrm<>'invalid attachment' then raise; end if; end;
  perform set_config('request.jwt.claims',json_build_object('sub',doc,'role','authenticated')::text,true);
  if public.download_message_file(m.id)<>payload then raise exception 'recipient'; end if;
  perform public.read_messages(f);
  perform public.send_message(f,'Normal text');
  begin
    perform public.send_message_file(other_doc,'','bad.txt',payload,gen_random_uuid());
    raise exception 'doctor to doctor';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',json_build_object('sub',tech,'role','authenticated')::text,true);
  begin
    perform public.download_message_file(m.id);
    raise exception 'third party';
  exception when insufficient_privilege then null; end;
  copy:=public.send_message_file(partner,'For review','demo.txt',payload,gen_random_uuid());
  perform set_config('request.jwt.claims',json_build_object('sub',partner,'role','authenticated')::text,true);
  if public.download_message_file(copy.id)<>payload then raise exception 'partner'; end if;
  reset role;
  insert into auth.mfa_factors(user_id,status) values(doc,'verified');
  perform set_config('request.jwt.claims',json_build_object('sub',doc,'role','authenticated')::text,true);
  set local role authenticated;
  begin
    perform public.download_message_file(m.id);
    raise exception 'missing MFA';
  exception when insufficient_privilege then null; end;
  reset role;
  delete from public.messages where id=m.id;
  if exists(select from private.message_files where message_id=m.id) then raise exception 'retention'; end if;
  raise exception 'MESSAGE FILE CHECKS PASSED';
end $$;
