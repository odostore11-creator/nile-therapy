-- Synthetic, self-rolling test. Exercise actual grants, queue policy, routing and multi-row rollback.
do $$
declare founder uuid; doc uuid; other_doc uuid; pid bigint; d date:=current_date+60; batch uuid:=gen_random_uuid();
  slots jsonb; request jsonb; rid bigint; aid bigint;
begin
  select id into strict founder from public.profiles where username='abdurrahman';
  select id into strict doc from public.profiles where username='dr.mona';
  select id into strict other_doc from public.profiles where username='dr.salma';
  select jsonb_agg(jsonb_build_array('09:00','18:00')) into slots from generate_series(0,6);
  perform set_config('request.jwt.claims',json_build_object('sub',founder,'role','authenticated')::text,true);
  set local role authenticated;
  insert into public.patients(full_name) values('Planner example') returning id into pid;
  insert into public.doctor_schedules(doctor_id,hours,leave_ranges,travel_min)
    values(doc,slots,jsonb_build_array(jsonb_build_array(d+7,d+8)),20);
  if private.visit_available(doc,d,'08:59',60) or private.visit_available(doc,d,'17:15',60)
    or private.visit_available(doc,d+8,null,45) or not private.visit_available(doc,d,'17:00',60)
    then raise exception 'FAIL work hours'; end if;
  begin
    insert into public.appointments(doctor_id,patient_name,patient_id,appt_date,appt_time,duration_min,series_ref,series_position)
    values(doc,'Example',pid,d,'11:00',60,batch,1),(doc,'Example',pid,d+7,'11:00',60,batch,2);
    raise exception 'FAIL conflict';
  exception when raise_exception then if sqlerrm <> 'Visit series conflict' then raise; end if; end;
  if exists(select 1 from public.appointments where series_ref=batch) then raise exception 'FAIL partial series'; end if;
  insert into public.appointments(doctor_id,patient_name,patient_id,appt_date,appt_time,duration_min,series_ref,series_position)
    values(doc,'Example',pid,d,'11:00',60,batch,1),(doc,'Example',pid,d+14,'11:00',60,batch,2);
  begin
    insert into public.appointments(doctor_id,patient_name,patient_id,appt_date,appt_time,duration_min,series_ref,series_position)
      values(doc,'Example',pid,d+21,'11:00',60,batch,1);
    raise exception 'FAIL duplicate series index';
  exception when unique_violation then null; end;
  begin
    update public.doctor_schedules set hours=jsonb_set(hours,'{1}','["19:00","09:00"]') where doctor_id=doc;
    raise exception 'FAIL inverted shift';
  exception when raise_exception then if sqlerrm <> 'Invalid working hours' then raise; end if; end;
  select id into strict aid from public.appointments where series_ref=batch and series_position=1;
  if private.visit_available(doc,d,'10:30',60) or private.visit_available(doc,d,'12:15',45)
    or not private.visit_available(doc,d,'12:20',45) then raise exception 'FAIL transfer buffer'; end if;
  request := public.create_patient_request(jsonb_build_object('patient_name','Demo','address','Nasr City',
    'lat',30.06,'lng',31.35,'session_type','Home visit','preferred_date',d+7));
  if request->>'reason' is distinct from 'schedule_conflict' then raise exception 'FAIL leave routing'; end if;
  rid := (request->>'id')::bigint;
  perform set_config('request.jwt.claims',json_build_object('sub',doc,'role','authenticated')::text,true);
  if not exists(select 1 from public.doctor_schedules where doctor_id=doc)
    or exists(select 1 from public.patient_requests where id=rid) or exists(select 1 from public.open_requests_for_me() where id=rid)
    then raise exception 'FAIL unavailable doctor'; end if;
  begin perform public.claim_patient_request(rid); raise exception 'FAIL claim';
    exception when raise_exception then if sqlerrm <> 'Outside available schedule' then raise; end if; end;
  update public.doctor_schedules set travel_min=10 where doctor_id=doc;
  if found then raise exception 'FAIL doctor edited schedule'; end if;
  update public.appointments set visit_stage='confirmed' where id=aid;
  if not found then raise exception 'FAIL doctor stage'; end if;
  begin
    update public.appointments set visit_stage='no_show', status='cancelled' where id=aid;
    raise exception 'FAIL future no-show';
  exception when raise_exception then if sqlerrm <> 'Visit date has not arrived' then raise; end if; end;
  update public.appointments set appt_date=current_date where id=aid;
  update public.appointments set visit_stage='no_show', status='cancelled' where id=aid;
  if not exists(select 1 from public.appointments where id=aid and status='cancelled' and visit_stage='no_show' and session_id is null)
    then raise exception 'FAIL missed visit'; end if;
  update public.appointments set status='planned' where id=aid;
  if not exists(select 1 from public.appointments where id=aid and visit_stage='planned') then raise exception 'FAIL reopen'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',other_doc,'role','authenticated')::text,true);
  if exists(select 1 from public.doctor_schedules where doctor_id=doc) or not exists(select 1 from public.open_requests_for_me() where id=rid)
    then raise exception 'FAIL scope or fallback'; end if;
  update public.appointments set visit_stage='arrived' where id=aid;
  if found then raise exception 'FAIL other doctor edited visit'; end if;
  perform public.claim_patient_request(rid);
  if not exists(select 1 from public.patient_requests where id=rid and assigned_doctor_id=other_doc and status='claimed')
    then raise exception 'FAIL available doctor claim'; end if;
  if has_table_privilege('anon','public.doctor_schedules','select') then raise exception 'FAIL anon'; end if;
  raise exception 'VISIT PLANNING CHECKS PASSED';
end $$;
