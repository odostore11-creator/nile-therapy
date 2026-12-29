-- Demo database only, like the other checks. Any result rolls back.
do $$
declare
  founder uuid; doctor uuid; p1 bigint; p2 bigint; visit bigint; sid bigint; change_id bigint;
  entry jsonb; rid bigint; rejected boolean := false;
begin
  select id into strict founder from public.profiles where username='abdurrahman';
  select id into strict doctor from public.profiles where username='dr.mona';
  insert into public.patients(full_name) values('Demo Name') returning id into p1;
  insert into public.patients(full_name) values('Demo Name') returning id into p2;
  insert into public.appointments(doctor_id,patient_name,patient_id,appt_date)
    values(doctor,'Demo Name',p1,current_date) returning id into visit;
  insert into public.patient_requests(patient_id,patient_name,lat,lng,preferred_date,status,reason,opened_at)
    values(p1,'Demo Name',30,31,current_date+40,'open','no_area',now()) returning id into rid;

  perform set_config('request.jwt.claims',json_build_object('sub',founder,'role','authenticated')::text,true);
  set local role authenticated;
  entry := jsonb_build_object('client_ref',gen_random_uuid(),'doctor_id',doctor,'patient_id',p2,
    'patient_name','Demo Name','session_date',current_date,'location','Demo','session_type','Home visit','notes','');
  begin
    perform public.record_founder_session(entry,-1,50);
  exception when check_violation then rejected := true; end;
  if not rejected or exists(select from public.sessions where client_ref=(entry->>'client_ref')::uuid)
    then raise exception 'FAIL: fee error did not roll back'; end if;
  sid := (public.record_founder_session(entry,500,0)->>'id')::bigint;
  if (public.record_founder_session(entry,500,0)->>'id')::bigint is distinct from sid then raise exception 'FAIL: retry changed session'; end if;
  if not exists(select from public.appointments where id=visit and status='planned') then raise exception 'FAIL: namesake visit closed'; end if;
  delete from public.sessions where id=sid;
  select id into strict change_id from public.change_log where table_name='sessions' and action='delete' and row_id=sid::text;
  perform public.restore_portal_record(change_id);
  perform public.restore_portal_record(change_id);
  if (select count(*) from public.sessions s join public.session_fees f on f.session_id=s.id
      where client_ref=(entry->>'client_ref')::uuid and price=500 and commission=0) <> 1
    then raise exception 'FAIL: restoring fee or dedupe'; end if;
  reset role;
  perform set_config('request.jwt.claims',json_build_object('sub',doctor,'role','authenticated')::text,true);
  set local role authenticated;
  if exists(select from public.open_requests_for_me() where id=rid) or exists(select from public.patient_requests where id=rid)
    then raise exception 'FAIL: no-area request in doctor list'; end if;
  begin perform public.claim_patient_request(rid); raise exception 'FAIL: no-area claim';
  exception when others then if sqlerrm <> 'This request has passed to the founders' then raise; end if; end;
  begin perform public.record_founder_session(entry,500,0); raise exception 'FAIL: founder save';
  exception when others then if sqlerrm <> 'Not allowed' then raise; end if; end;
  begin perform public.restore_portal_record(change_id); raise exception 'FAIL: founder restore';
  exception when others then if sqlerrm <> 'Not allowed' then raise; end if; end;
  reset role;
  raise exception 'ALL RELIABILITY CHECKS PASSED. Rolled back.';
end $$;
