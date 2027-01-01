do $$
declare f uuid; d uuid; a record;
begin
  select id into strict f from public.profiles where username='founder2';
  select id into strict d from public.profiles where username='dr.mona';
  if has_function_privilege('anon','public.clinical_activity()','execute') then raise exception 'anon'; end if;
  insert into public.sessions(doctor_id,patient_name,location,session_date,location_url)
    select f,'Demo','Test',current_date-i,'https://example.invalid' from unnest(array[1,8,31]) i;
  perform set_config('request.jwt.claims',json_build_object('sub',d,'role','authenticated')::text,true);
  set local role authenticated;
  if exists(select from public.clinical_activity()) then raise exception 'doctor access'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',f,'role','authenticated')::text,true);
  select * into strict a from public.clinical_activity() where id=f;
  if a.role <> 'admin' or a.sessions_7d<>1 or a.sessions_30d<>2 then raise exception 'founder counts'; end if;
  if not exists(select from public.clinical_activity() where id=d and role='doctor')
    or exists(select from public.doctor_activity() where id=f)
    or exists(select from public.clinical_activity() where role not in ('admin','doctor'))
    then raise exception 'activity roster'; end if;
end $$;
