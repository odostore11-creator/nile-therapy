-- One founder submission, one transaction. Preserve the default fee when both fields are blank.
create function public.record_founder_session(entry jsonb, price_input integer, commission_input integer)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare s public.sessions; saved bigint;
begin
  if not private.is_founder() then raise exception 'Not allowed'; end if;
  s := jsonb_populate_record(null::public.sessions, entry);
  if s.client_ref is null then raise exception 'Missing client reference'; end if;
  insert into public.sessions(doctor_id,patient_id,patient_name,location,location_url,session_date,session_time,session_type,duration_min,notes,client_ref)
  values(s.doctor_id,s.patient_id,s.patient_name,s.location,coalesce(s.location_url,''),s.session_date,s.session_time,s.session_type,s.duration_min,s.notes,s.client_ref)
  on conflict (client_ref) where client_ref is not null do nothing returning id into saved;
  if saved is null then
    select id into strict saved from public.sessions
    where client_ref=s.client_ref and doctor_id=s.doctor_id and patient_id is not distinct from s.patient_id
      and patient_name=s.patient_name and session_date=s.session_date and session_time is not distinct from s.session_time;
  elsif price_input is not null or commission_input is not null then
    insert into public.session_fees(session_id,price,commission) values(saved,price_input,commission_input)
      on conflict(session_id) do update set price=excluded.price,commission=excluded.commission;
  end if;
  return jsonb_build_object('id',saved);
end $$;
revoke all on function public.record_founder_session(jsonb,integer,integer) from public,anon;
grant execute on function public.record_founder_session(jsonb,integer,integer) to authenticated;

-- Capture the fee in founder-only history before the foreign key cascade removes it.
drop trigger sessions_log on public.sessions;
create trigger sessions_log after insert or update on public.sessions for each row execute function private.log_change();
create function private.log_deleted_session() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare fee jsonb;
begin
  select jsonb_build_object('price',price,'commission',commission) into fee
    from public.session_fees where session_id=old.id for update;
  insert into public.change_log(table_name,row_id,action,actor_id,old_data)
    values('sessions',old.id::text,'delete',auth.uid(),to_jsonb(old)||jsonb_build_object('saved_fee',fee));
  return old;
end $$;
revoke all on function private.log_deleted_session() from public,anon,authenticated;
create trigger sessions_log_delete before delete on public.sessions for each row execute function private.log_deleted_session();

-- The deletion itself is locked and marked, independent of filters and audit pagination.
alter table public.change_log add column restored_at timestamptz;
create function private.restore_portal_record(change_id bigint) returns void
language plpgsql security definer set search_path = ''
as $$
declare c public.change_log; s public.sessions; a public.appointments; saved bigint; fee jsonb;
begin
  if not private.is_founder() then raise exception 'Not allowed'; end if;
  select * into strict c from public.change_log where id=change_id and action='delete'
    and table_name in ('sessions','appointments') for update;
  if c.restored_at is not null then return; end if;
  if c.table_name='sessions' then
    s := jsonb_populate_record(null::public.sessions,c.old_data);
    if not exists(select 1 from public.patients where id=s.patient_id) then s.patient_id := null; end if;
    insert into public.sessions(doctor_id,patient_id,patient_name,location,location_url,session_date,session_time,session_type,duration_min,notes,client_ref)
      values(s.doctor_id,s.patient_id,s.patient_name,s.location,coalesce(s.location_url,''),s.session_date,s.session_time,s.session_type,s.duration_min,s.notes,s.client_ref)
      returning id into saved;
    -- Never invent a historical fee from today's defaults. Older history has no snapshot.
    delete from public.session_fees where session_id=saved;
    fee := c.old_data->'saved_fee';
    if jsonb_typeof(fee)='object' then
      insert into public.session_fees(session_id,price,commission)
        values(saved,(fee->>'price')::integer,(fee->>'commission')::integer);
    end if;
  else
    a := jsonb_populate_record(null::public.appointments,c.old_data);
    if not exists(select 1 from public.patients where id=a.patient_id) then a.patient_id := null; end if;
    if not exists(select 1 from public.sessions where id=a.session_id) then a.session_id := null; end if;
    insert into public.appointments(doctor_id,patient_id,patient_name,location,location_url,appt_date,appt_time,session_type,duration_min,notes,status,session_id)
      values(a.doctor_id,a.patient_id,a.patient_name,a.location,coalesce(a.location_url,''),a.appt_date,a.appt_time,a.session_type,a.duration_min,a.notes,a.status,a.session_id);
  end if;
  update public.change_log set restored_at=now() where id=c.id;
end $$;
revoke all on function private.restore_portal_record(bigint) from public,anon;
grant execute on function private.restore_portal_record(bigint) to authenticated;

-- Expose only an invoker entry point. The private operation enforces founder access.
create function public.restore_portal_record(change_id bigint) returns void
language sql security invoker set search_path = ''
as $$ select private.restore_portal_record(change_id) $$;
revoke all on function public.restore_portal_record(bigint) from public,anon;
grant execute on function public.restore_portal_record(bigint) to authenticated;


-- Name fallback is only for legacy rows without an ID.
create or replace function private.autolink_session() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare appt public.appointments;
begin
  if coalesce(current_setting('nile.completing', true), '') = '1' then return new; end if;  -- "Mark done" links it itself
  select * into appt from public.appointments a
   where a.doctor_id = new.doctor_id and a.appt_date = new.session_date and a.status = 'planned' and a.session_id is null
     and ((new.patient_id is not null and a.patient_id = new.patient_id)
       or ((new.patient_id is null or a.patient_id is null) and lower(regexp_replace(trim(a.patient_name), '\s+', ' ', 'g')) = lower(regexp_replace(trim(new.patient_name), '\s+', ' ', 'g'))))
   order by (a.patient_id = new.patient_id) desc nulls last, abs(extract(epoch from (coalesce(a.appt_time, new.session_time, time '00:00') - coalesce(new.session_time, a.appt_time, time '00:00'))))
   limit 1 for update;
  if appt.id is not null then
    update public.appointments set status = 'done', session_id = new.id, patient_id = coalesce(patient_id, new.patient_id) where id = appt.id;
    if new.patient_id is null and appt.patient_id is not null then
      update public.sessions set patient_id = appt.patient_id where id = new.id;
    end if;
  end if;
  return new;
end $$;

create or replace function public.complete_appointment(
  appt_id bigint, p_patient_name text, p_location text, p_session_date date, p_session_time time,
  p_session_type text, p_duration_min integer, p_notes text, p_location_url text default ''
) returns bigint
language plpgsql security invoker set search_path = ''
as $$
declare
  a public.appointments;
  new_id bigint;
begin
  select * into a from public.appointments where id = appt_id for update;
  if not found then raise exception 'Visit not found'; end if;
  if a.status <> 'planned' then raise exception 'This visit is already closed'; end if;
  if lower(regexp_replace(trim(a.patient_name), '\s+', ' ', 'g')) is distinct from
     lower(regexp_replace(trim(p_patient_name), '\s+', ' ', 'g')) then
    raise exception 'The booked patient has changed';
  end if;
  perform set_config('nile.completing', '1', true);
  insert into public.sessions (doctor_id, patient_id, patient_name, location, location_url, session_date, session_time, session_type, duration_min, notes)
  values (a.doctor_id, a.patient_id, p_patient_name, p_location, coalesce(nullif(p_location_url, ''), a.location_url), p_session_date, p_session_time,
          coalesce(p_session_type, ''), p_duration_min, coalesce(p_notes, ''))
  returning id into new_id;
  perform set_config('nile.completing', '', true);
  update public.appointments set status = 'done', session_id = new_id where id = appt_id;
  return new_id;
end $$;

-- Requests without configured coverage require founder review.
drop policy "founders see all requests; doctors see open ones they have room for, and their own" on public.patient_requests;
create policy "founders see all requests; doctors see open ones they have room for, and their own" on public.patient_requests
  for select to authenticated
  using ((select private.is_founder())
      or ((select private.is_active_doctor()) and (
            assigned_doctor_id = (select auth.uid())
         or (status = 'open' and reason not in ('out_of_area', 'visit_cancelled', 'no_location', 'no_area') and opened_at > now() - private.open_window()
             and private.day_load((select auth.uid()), preferred_date) < private.daily_limit()))));

create or replace function public.claim_patient_request(req_id bigint) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r public.patient_requests; me uuid := auth.uid();
begin
  if not private.is_active_doctor() then raise exception 'Only doctors can take patients'; end if;
  select * into r from public.patient_requests where id = req_id for update;
  if not found or r.status <> 'open' then raise exception 'This patient was already taken'; end if;
  if r.reason in ('out_of_area', 'visit_cancelled', 'no_location', 'no_area') or r.opened_at <= now() - private.open_window() then raise exception 'This request has passed to the founders'; end if;
  if private.day_load(me, r.preferred_date) >= private.daily_limit() then raise exception 'You already have 5 visits that day'; end if;
  update public.patient_requests set status = 'claimed', assigned_doctor_id = me, appointment_id = private.book_request(r, me), resolved_at = now()
   where id = req_id;
  return jsonb_build_object('id', req_id, 'status', 'claimed');
end $$;

create or replace function public.open_requests_for_me() returns table (id bigint, patient_name text, phone text, address text, lat double precision,
  lng double precision, preferred_date date, preferred_time time, session_type text, duration_min integer, notes text, opened_at timestamptz, km numeric)
language sql stable security definer set search_path = ''
as $$
  select r.id, r.patient_name, r.phone, r.address, r.lat, r.lng, r.preferred_date, r.preferred_time, r.session_type, r.duration_min, r.notes, r.opened_at,
         (select round((min(extensions.st_distance(a.geom::extensions.geography,
                 extensions.st_setsrid(extensions.st_makepoint(r.lng, r.lat), 4326)::extensions.geography)) / 1000)::numeric, 1)
            from public.doctor_areas a where a.doctor_id = auth.uid())
    from public.patient_requests r
   where private.is_active_doctor() and r.status = 'open' and r.reason not in ('out_of_area', 'visit_cancelled', 'no_location', 'no_area')
     and r.lat is not null and r.opened_at > now() - private.open_window()
     and private.day_load(auth.uid(), r.preferred_date) < private.daily_limit()
   order by 13 nulls last, r.opened_at
$$;
