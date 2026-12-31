-- Phase 5. Run as a single transaction. Do not wait behind long-running writes.
set local lock_timeout = '3s';

-- Hosted default grants left table administration rights after DML was restricted.
-- Preserve per-column grants, service access and all restrictive MFA policies.
revoke truncate, references, trigger on public.messages, public.notifications,
  public.push_subscriptions from anon, authenticated;
do $$
begin
  if to_regclass('public.coverage_zones') is not null then
    revoke truncate, references, trigger on public.coverage_zones from anon, authenticated;
  end if;
  -- Zone columns are part of the hosted routing schema, absent on some fresh installs.
  if exists(select from information_schema.columns where table_schema='public'
      and table_name='appointments' and column_name='zone_code') then
    create index appointments_zone_code_idx on public.appointments(zone_code);
  end if;
  if exists(select from information_schema.columns where table_schema='public'
      and table_name='patient_requests' and column_name='zone_code') then
    create index patient_requests_zone_code_idx on public.patient_requests(zone_code);
  end if;
end $$;

-- Combine permissive predicates only. Role is not an editable profile column.
drop policy "tech reads founders' names" on public.profiles;
drop policy "tech reads partners' names" on public.profiles;
drop policy "own profile, or founders see all" on public.profiles;
create policy profile_read on public.profiles for select to authenticated using (
  id=(select auth.uid()) or (select private.is_founder())
  or ((select private.is_tech()) and role in ('admin','tech','partner')));
drop policy "founders edit doctor profiles" on public.profiles;
drop policy "founders edit partner profiles" on public.profiles;
create policy profile_clinical_partner_update on public.profiles for update to authenticated
  using ((select private.is_founder()) and role in ('doctor','partner'))
  with check ((select private.is_founder()) and role in ('doctor','partner'));

drop policy "founders set the commission" on public.tech_commission;
drop policy "tech reads the commission" on public.tech_commission;
drop policy "founders record payouts" on public.tech_payouts;
drop policy "tech reads payouts" on public.tech_payouts;
do $$
declare t regclass;
begin
  foreach t in array array['public.tech_commission'::regclass,'public.tech_payouts'::regclass] loop
    execute format('create policy financial_read on %s for select to authenticated
      using ((select private.is_founder()) or (select private.is_tech()))',t);
    execute format('create policy founder_insert on %s for insert to authenticated
      with check ((select private.is_founder()))',t);
    execute format('create policy founder_update on %s for update to authenticated
      using ((select private.is_founder())) with check ((select private.is_founder()))',t);
    execute format('create policy founder_delete on %s for delete to authenticated
      using ((select private.is_founder()))',t);
  end loop;
end $$;

-- Polling: calculate load once for each distinct candidate date, never across requests.
create or replace function public.open_requests_for_me() returns table (
  id bigint, patient_name text, phone text, address text, lat double precision, lng double precision,
  preferred_date date, preferred_time time, session_type text, duration_min integer, notes text,
  opened_at timestamptz, km numeric)
language plpgsql stable security definer set search_path = '' as $$
declare doc uuid;
begin
  perform private.require_portal_verification();
  -- Avoid planning the spatial query for the usual empty queue.
  if not exists (select from public.patient_requests r where r.status='open'
      and r.opened_at > now()-private.open_window()) then return; end if;
  if not coalesce(private.is_active_doctor(),false) then return; end if;
  doc := auth.uid();
  return query
  with candidates as materialized (
    select r.id,r.preferred_date from public.patient_requests r
    where r.status='open' and r.reason not in ('out_of_area','visit_cancelled','no_location','no_area')
      and r.lat is not null and r.opened_at > now()-private.open_window()
  ), dates as materialized (
    select distinct c.preferred_date as day from candidates c
  ), available_dates as materialized (
    select d.day from dates d
    where private.day_load(doc,d.day)<private.daily_limit()
  )
  select r.id,r.patient_name,r.phone,r.address,r.lat,r.lng,r.preferred_date,r.preferred_time,
    r.session_type,r.duration_min,r.notes,r.opened_at,
    (select round((min(extensions.st_distance(a.geom::extensions.geography,
      extensions.st_setsrid(extensions.st_makepoint(r.lng,r.lat),4326)::extensions.geography))/1000)::numeric,1)
      from public.doctor_areas a where a.doctor_id=doc)
  from candidates c join available_dates d on d.day=c.preferred_date
  join public.patient_requests r on r.id=c.id
  where private.visit_available(doc,r.preferred_date,r.preferred_time,r.duration_min)
  order by 13 nulls last,r.opened_at;
end $$;

-- One recent-session scan per doctor. Retain the indexed all-time last session lookup.
create or replace function public.doctor_activity() returns table (
  id uuid, full_name text, phone text, active boolean, last_seen timestamptz, last_sign_in timestamptz,
  sessions_7d bigint, sessions_30d bigint, avg_delay_days numeric, late_30d bigint, open_visits bigint,
  last_session date, active_days_30d bigint)
language sql stable security definer set search_path = '' as $$
  select private.require_portal_verification();
  select p.id,p.full_name,p.phone,p.active,a.last_seen,u.last_sign_in_at,
    stats.week_count,stats.month_count,stats.delay,stats.late,
    (select count(*) from public.appointments ap where ap.doctor_id=p.id
      and ap.status='planned' and ap.appt_date<current_date),
    (select max(s.session_date) from public.sessions s where s.doctor_id=p.id),a.days
  from public.profiles p left join auth.users u on u.id=p.id
  cross join lateral (
    select max(ad.last_at) last_seen,count(distinct ad.day) filter(where ad.day>current_date-30) days
    from public.activity_days ad where ad.user_id=p.id
  ) a
  cross join lateral (
    select count(*) filter(where s.session_date>current_date-7) week_count,count(*) month_count,
      round(avg(greatest(0,(s.created_at at time zone 'Africa/Cairo')::date-s.session_date))
        filter(where s.client_ref is not null),1) delay,
      count(*) filter(where s.client_ref is not null and
        (s.created_at at time zone 'Africa/Cairo')::date-s.session_date>2) late
    from public.sessions s where s.doctor_id=p.id and s.session_date>current_date-30
  ) stats
  where (select private.is_founder()) and p.role='doctor'
  order by p.active desc,p.full_name
$$;
