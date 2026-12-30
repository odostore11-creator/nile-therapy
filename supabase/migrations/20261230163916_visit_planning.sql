-- Structured schedules are opt-in. Keep the existing profile description intact.
create table public.doctor_schedules (
  doctor_id uuid primary key references public.profiles(id) on delete cascade,
  hours jsonb not null check (jsonb_typeof(hours)='array' and jsonb_array_length(hours)=7),
  leave_ranges jsonb not null default '[]' check (jsonb_typeof(leave_ranges)='array' and jsonb_array_length(leave_ranges)<=100),
  travel_min integer not null default 0 check (travel_min between 0 and 180),
  updated_at timestamptz not null default now()
);
alter table public.doctor_schedules enable row level security;
revoke all on public.doctor_schedules from public, anon, authenticated;
grant select on public.doctor_schedules to authenticated;
grant insert(doctor_id,hours,leave_ranges,travel_min), update(hours,leave_ranges,travel_min) on public.doctor_schedules to authenticated;
create policy "Read own schedule or manage team" on public.doctor_schedules for select to authenticated
  using ((select private.is_founder()) or ((select private.is_active_doctor()) and doctor_id=(select auth.uid())));
create policy "Founders add schedules" on public.doctor_schedules for insert to authenticated
  with check ((select private.is_founder()) and private.is_doctor(doctor_id));
create policy "Founders change schedules" on public.doctor_schedules for update to authenticated
  using ((select private.is_founder())) with check ((select private.is_founder()) and private.is_doctor(doctor_id));
alter publication supabase_realtime add table public.doctor_schedules;

-- Sunday is index zero, null is a day off. Leave includes both dates.
create function private.validate_work_week() returns trigger language plpgsql set search_path='' as $$
declare pair jsonb;
begin
  for pair in select value from jsonb_array_elements(new.hours) loop
    if pair='null'::jsonb then continue; end if;
    if jsonb_typeof(pair)<>'array' or jsonb_array_length(pair)<>2 or
       coalesce(pair->>0,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or coalesce(pair->>1,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
       or (pair->>0)::time >= (pair->>1)::time then raise exception 'Invalid working hours'; end if;
  end loop;
  for pair in select value from jsonb_array_elements(new.leave_ranges) loop
    if jsonb_typeof(pair)<>'array' or jsonb_array_length(pair)<>2 or
       coalesce(pair->>0,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or coalesce(pair->>1,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or (pair->>0)::date > (pair->>1)::date then raise exception 'Invalid leave dates'; end if;
  end loop;
  new.updated_at := clock_timestamp();
  return new;
end $$;
revoke all on function private.validate_work_week() from public, anon, authenticated;
create trigger check_work_week before insert or update on public.doctor_schedules
  for each row execute function private.validate_work_week();

alter table public.appointments
  add column visit_stage text not null default 'planned' check(visit_stage in ('planned','confirmed','en_route','arrived','no_show')),
  add column series_ref uuid, add column series_position smallint,
  add constraint appointment_series_pair check ((series_ref is null and series_position is null)
    or (series_ref is not null and series_position is not null and series_position between 1 and 52));
create unique index appointment_series_once on public.appointments(series_ref,series_position) where series_ref is not null;
grant insert(series_ref,series_position), update(visit_stage) on public.appointments to authenticated;

-- Apply availability and transfer time to automated bookings only after a founder saves hours.
-- A repeated series always checks overlaps. Single manual bookings retain founder override.
create function private.visit_available(doc uuid, d date, tm time, minutes integer, strict_check boolean default false)
returns boolean language plpgsql security invoker set search_path='' as $$
declare rule public.doctor_schedules; shift jsonb; gap interval; duration interval;
begin
  select * into rule from public.doctor_schedules where doctor_id=doc;
  if not found and not strict_check then return true; end if;
  gap := make_interval(mins => coalesce(rule.travel_min,0));
  duration := make_interval(mins => coalesce(nullif(minutes,0),45));
  if rule.doctor_id is not null then
    shift := rule.hours -> extract(dow from d)::int;
    if shift='null'::jsonb or exists (select 1 from jsonb_array_elements(rule.leave_ranges) p
      where d between (p->>0)::date and (p->>1)::date) then return false; end if;
    if tm is null then return d+(shift->>0)::time+duration <= d+(shift->>1)::time; end if;
    if tm<(shift->>0)::time or d+tm+duration>d+(shift->>1)::time then return false; end if;
  end if;
  if tm is null then return true; end if;
  if d+tm+duration > (d+1)::timestamp then return false; end if;
  return not exists (
    select 1 from (
      select a.appt_time as t,a.duration_min as mins from public.appointments a
        where a.doctor_id=doc and a.appt_date=d and a.status in ('planned','done')
      union all
      select s.session_time,s.duration_min from public.sessions s
        where s.doctor_id=doc and s.session_date=d and not exists(select 1 from public.appointments a where a.session_id=s.id)
    ) v where v.t is not null and d+tm < d+v.t+make_interval(mins=>coalesce(nullif(v.mins,0),45))+gap
      and d+v.t < d+tm+duration+gap
  );
end $$;
revoke all on function private.visit_available(uuid,date,time,integer,boolean) from public,anon;
grant execute on function private.visit_available(uuid,date,time,integer,boolean) to authenticated;

create function private.check_planned_visit() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' and new.series_ref is not null then
    if not private.is_founder() or new.patient_id is null or new.appt_time is null or coalesce(new.duration_min,0)<=0
      or not exists(select 1 from public.profiles where id=new.doctor_id and active and role in ('admin','doctor'))
      then raise exception 'Invalid visit series'; end if;
    perform pg_advisory_xact_lock(hashtextextended(new.doctor_id::text || new.appt_date::text,0));
    if private.day_load(new.doctor_id,new.appt_date)>=private.daily_limit()
       or not private.visit_available(new.doctor_id,new.appt_date,new.appt_time,new.duration_min,true)
       then raise exception 'Visit series conflict'; end if;
  end if;
  if new.status='done' or (new.status='cancelled' and new.visit_stage<>'no_show') then
    new.visit_stage := 'planned';
  elsif new.status='planned' then
    if tg_op='UPDATE' and (old.status<>'planned' or new.doctor_id<>old.doctor_id or new.appt_date<>old.appt_date
      or new.appt_time is distinct from old.appt_time or new.patient_id is distinct from old.patient_id)
      then new.visit_stage := 'planned'; end if;
    if new.visit_stage='no_show' then raise exception 'Cancel a missed visit first'; end if;
  end if;
  if new.appt_date > (now() at time zone 'Africa/Cairo')::date
    and (new.status='done' or new.visit_stage in ('no_show','arrived','en_route'))
    and (tg_op='INSERT' or old.status is distinct from new.status or old.visit_stage is distinct from new.visit_stage
      or old.appt_date is distinct from new.appt_date) then
    raise exception 'Visit date has not arrived';
  end if;
  return new;
end $$;
revoke all on function private.check_planned_visit() from public,anon,authenticated;
create trigger check_planned_visit before insert or update on public.appointments
  for each row execute function private.check_planned_visit();

alter table public.patient_requests drop constraint patient_requests_reason_check;
alter table public.patient_requests add constraint patient_requests_reason_check
  check (reason in ('','nearest_full','no_area','out_of_area','visit_cancelled','no_location','schedule_conflict'));

create or replace function private.route_request(req_id bigint) returns void
language plpgsql security definer set search_path = ''
as $$
declare r public.patient_requests; pt extensions.geometry; best record;
begin
  select * into r from public.patient_requests where id = req_id for update;
  if r.lat is null or r.lng is null then
    update public.patient_requests set status = 'open', reason = 'no_location', opened_at = now() where id = req_id;
    return;
  end if;
  pt := extensions.st_setsrid(extensions.st_makepoint(r.lng, r.lat), 4326);
  select a.doctor_id,
         extensions.st_distance(a.geom::extensions.geography, pt::extensions.geography) / 1000 as km,
         extensions.st_distance(extensions.st_centroid(a.geom)::extensions.geography, pt::extensions.geography) as to_middle
    into best
    from public.doctor_areas a join public.profiles d on d.id = a.doctor_id and d.role = 'doctor' and d.active
   order by 2, 3 limit 1;
  -- Serialize the availability check with competing series and claims for the same doctor/day.
  if best.doctor_id is not null and best.km <= private.max_outside_km() then
    perform pg_advisory_xact_lock(hashtextextended(best.doctor_id::text || r.preferred_date::text,0));
  end if;
  if best.doctor_id is null then
    update public.patient_requests set status = 'open', reason = 'no_area', opened_at = now() where id = req_id;
  elsif best.km > private.max_outside_km() then
    update public.patient_requests set status = 'open', reason = 'out_of_area', nearest_doctor_id = best.doctor_id,
           nearest_km = round(best.km::numeric, 2), opened_at = now() where id = req_id;
  elsif not private.visit_available(best.doctor_id,r.preferred_date,r.preferred_time,r.duration_min) then
    update public.patient_requests set status='open',reason='schedule_conflict',nearest_doctor_id=best.doctor_id,
      nearest_km=round(best.km::numeric,2),opened_at=now() where id=req_id;
  elsif private.day_load(best.doctor_id, r.preferred_date) < private.daily_limit() then
    update public.patient_requests set status = 'assigned', reason = '', nearest_doctor_id = best.doctor_id, nearest_km = round(best.km::numeric, 2),
           assigned_doctor_id = best.doctor_id, appointment_id = private.book_request(r, best.doctor_id), resolved_at = now()
     where id = req_id;
  else
    update public.patient_requests set status = 'open', reason = 'nearest_full', nearest_doctor_id = best.doctor_id,
           nearest_km = round(best.km::numeric, 2), opened_at = now() where id = req_id;
  end if;
end $$;

create or replace function public.claim_patient_request(req_id bigint) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r public.patient_requests; me uuid := auth.uid();
begin
  if not private.is_active_doctor() then raise exception 'Only doctors can take patients'; end if;
  select * into r from public.patient_requests where id = req_id for update;
  if not found or r.status <> 'open' then raise exception 'This patient was already taken'; end if;
  if r.reason in ('out_of_area', 'visit_cancelled', 'no_location', 'no_area') or r.opened_at <= now() - private.open_window() then raise exception 'This request has passed to the founders'; end if;
  perform pg_advisory_xact_lock(hashtextextended(me::text || r.preferred_date::text,0));
  if not private.visit_available(me,r.preferred_date,r.preferred_time,r.duration_min) then raise exception 'Outside available schedule'; end if;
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
     and private.visit_available(auth.uid(),r.preferred_date,r.preferred_time,r.duration_min)
     and private.day_load(auth.uid(), r.preferred_date) < private.daily_limit()
   order by 13 nulls last, r.opened_at
$$;

drop policy "founders see all requests; doctors see open ones they have room for, and their own" on public.patient_requests;
create policy "founders see all requests; doctors see open ones they have room for, and their own" on public.patient_requests
  for select to authenticated
  using ((select private.is_founder())
      or ((select private.is_active_doctor()) and (
            assigned_doctor_id = (select auth.uid())
         or (status = 'open' and reason not in ('out_of_area', 'visit_cancelled', 'no_location', 'no_area') and opened_at > now() - private.open_window()
             and private.visit_available((select auth.uid()), preferred_date, preferred_time, duration_min)
             and private.day_load((select auth.uid()), preferred_date) < private.daily_limit()))));
