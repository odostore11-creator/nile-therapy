-- Database review (2026-11-29): keep the portal fast as data grows. No change to who can see what.

-- 1. Patients: the access rule used to run can_see_patient(id) once per patient row (3 lookups each). The list of a
--    doctor's own patients is now worked out once per query. Same meaning as before:
--    founders see all; an active doctor sees patients they added, or ones they have a session, visit or referral with.
create or replace function private.my_patient_ids() returns setof bigint
language sql stable security definer set search_path = '' as $$
  select s.patient_id from public.sessions s where s.doctor_id = auth.uid() and s.patient_id is not null
  union select a.patient_id from public.appointments a where a.doctor_id = auth.uid() and a.patient_id is not null
  union select r.patient_id from public.referrals r where r.assigned_doctor_id = auth.uid() and r.patient_id is not null
$$;
revoke all on function private.my_patient_ids() from public;
grant execute on function private.my_patient_ids() to authenticated;

drop policy "founders see all patients, doctors their own" on public.patients;
create policy "founders see all patients, doctors their own" on public.patients for select to authenticated using (
  (select private.is_founder())
  or ((select private.is_active_doctor()) and (created_by = (select auth.uid()) or id in (select private.my_patient_ids()))));

drop policy "founders and their doctors edit patients" on public.patients;
create policy "founders and their doctors edit patients" on public.patients for update to authenticated
  using ((select private.is_founder())
    or ((select private.is_active_doctor()) and (created_by = (select auth.uid()) or id in (select private.my_patient_ids()))))
  with check ((select private.is_founder())
    or ((select private.is_active_doctor()) and (created_by = (select auth.uid()) or id in (select private.my_patient_ids()))));

-- 2. Indexes for the session lists (sorted by date, time, id; founders' list and each doctor's list) and the
--    referral lookup above, plus foreign keys the advisor found without an index.
create index if not exists sessions_list_idx on public.sessions (session_date desc, session_time desc nulls last, id desc);
create index if not exists sessions_doctor_list_idx on public.sessions (doctor_id, session_date desc, session_time desc nulls last, id desc);
drop index if exists public.sessions_date_idx; -- replaced by sessions_list_idx
create index if not exists referrals_doctor_patient_idx on public.referrals (assigned_doctor_id, patient_id);
create index if not exists referrals_assigned_by_idx on public.referrals (assigned_by);
create index if not exists fee_defaults_doctor_idx on public.fee_defaults (doctor_id);
create index if not exists client_errors_user_idx on public.client_errors (user_id);
create index if not exists tech_payouts_marked_by_idx on public.tech_payouts (marked_by);
create index if not exists email_settings_updated_by_idx on public.email_settings (updated_by);

-- 3. Change history keeps 180 days (Omar's OK, 2026-11-29). Runs nightly at 03:15 UTC.
select cron.schedule('change-log-retention', '15 3 * * *',
  $$delete from public.change_log where created_at < now() - interval '180 days'$$);

-- 4. The change history is no longer sent live to open pages (live.js no longer listens to it).
alter publication supabase_realtime drop table public.change_log;
