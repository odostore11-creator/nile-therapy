-- Synthetic fixtures only. The final exception rolls back the entire block.
do $$
declare founder uuid; doc uuid; other_doc uuid; pid bigint; other_pid bigint; plan uuid; n int;
begin
  select id into strict founder from public.profiles where role='admin' and active limit 1;
  select id into strict doc from public.profiles where role='doctor' and active limit 1;
  select id into strict other_doc from public.profiles where role='doctor' and active and id<>doc limit 1;
  insert into public.patients(full_name,created_by) values('Care Test',doc) returning id into pid;
  insert into public.patients(full_name,created_by) values('Other Test',other_doc) returning id into other_pid;
  perform set_config('request.jwt.claims', json_build_object('sub', founder, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.patient_care(patient_id,kind,doctor_id,title,start_date,due_date,session_target)
    values(pid,'plan',doc,'Example',current_date,current_date+10,8) returning id into plan;
  insert into public.patient_care(patient_id,kind,title,due_date) values(pid,'followup','Call',current_date);
  insert into public.patient_care(patient_id,kind,doctor_id,title,start_date,due_date,session_target)
    values(other_pid,'plan',doc,'No access from plan alone',current_date,current_date+10,8);
  begin
    insert into public.patient_care(patient_id,kind,doctor_id,title,start_date,due_date,session_target)
      values(pid,'plan',doc,'Duplicate',current_date,current_date+10,8);
    raise exception 'FAIL duplicate plan';
  exception when unique_violation then null; end;
  begin
    update public.patient_care set session_target = 0 where id=plan;
    raise exception 'FAIL invalid target';
  exception when check_violation then null; end;
  begin
    perform public.merge_patients(pid,other_pid);
    raise exception 'FAIL conflicting plans merged';
  exception when unique_violation then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', doc, 'role', 'authenticated')::text, true);
  if (select count(*) from public.patient_care where patient_id in (pid,other_pid))<>1
    or not exists(select 1 from public.patient_care where id=plan) then raise exception 'FAIL scope'; end if;
  update public.patient_care set title='Wrong' where id=plan;
  if found then raise exception 'FAIL doctor update'; end if;
  begin
    insert into public.patient_care(patient_id,kind,title,due_date) values(pid,'followup','Wrong',current_date);
    raise exception 'FAIL doctor insert';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', other_doc, 'role', 'authenticated')::text, true);
  if exists(select 1 from public.patient_care where patient_id in (pid,other_pid)) then raise exception 'FAIL other doctor'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', founder, 'role', 'authenticated')::text, true);
  update public.patient_care set closed_on=current_date, outcome='Finished' where id=plan;
  if not found then raise exception 'FAIL close'; end if;
  update public.patient_care set title='Changed' where id=plan;
  if found then raise exception 'FAIL closed record edit'; end if;
  perform public.merge_patients(pid,other_pid);
  if (select count(*) from public.patient_care where patient_id=other_pid)<>3 then raise exception 'FAIL lost care records'; end if;
  if has_table_privilege('anon','public.patient_care','select') or has_table_privilege('authenticated','public.patient_care','delete')
    then raise exception 'FAIL grants'; end if;
  raise exception 'PATIENT CARE CHECKS PASSED';
end $$;
