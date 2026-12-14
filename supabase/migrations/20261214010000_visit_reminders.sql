-- Evening reminder for visits not logged yet + Saturday "your week" summary for each doctor (2026-12-14).
-- Both are ordinary notifications (bell + phone push via the existing notifications_push trigger). They are written by
-- pg_cron, so there is no actor (actor_id null). Dates use Cairo time.

-- 19:00 Cairo (17:00 UTC; 20:00 in summer time): anyone who treats patients (doctors and founders) with booked visits
-- from the last 14 days up to today that are still "planned" gets one reminder. At most one per person per Cairo day.
create or replace function private.remind_open_visits() returns int
language plpgsql security definer set search_path = ''
as $$
declare r record; d date := (now() at time zone 'Africa/Cairo')::date; sent int := 0;
begin
  for r in
    select a.doctor_id, count(*) n, count(*) filter (where a.appt_date = d) today_n
    from public.appointments a join public.profiles p on p.id = a.doctor_id and p.active and p.role in ('doctor', 'admin')
    where a.status = 'planned' and a.appt_date between d - 14 and d
    group by a.doctor_id
  loop
    if exists (select 1 from public.notifications where user_id = r.doctor_id and kind = 'visits_open'
               and (created_at at time zone 'Africa/Cairo')::date = d) then continue; end if;
    perform private.notify(r.doctor_id, 'visits_open', '#/', jsonb_build_object('n', r.n, 'today', r.today_n), null);
    sent := sent + 1;
  end loop;
  return sent;
end $$;

-- Saturday 09:00 Cairo (07:00 UTC): each active doctor gets their week in numbers. Weeks start on Saturday (like the Overview).
create or replace function private.week_summaries() returns int
language plpgsql security definer set search_path = ''
as $$
declare r record; d date := (now() at time zone 'Africa/Cairo')::date; sent int := 0;
begin
  for r in
    select p.id,
      (select count(*) from public.sessions s where s.doctor_id = p.id and s.session_date between d - 7 and d - 1) sessions_n,
      (select count(*) from public.appointments a where a.doctor_id = p.id and a.status = 'planned' and a.appt_date between d and d + 6) upcoming_n,
      (select count(*) from public.appointments a where a.doctor_id = p.id and a.status = 'planned' and a.appt_date between d - 14 and d - 1) open_n
    from public.profiles p where p.role = 'doctor' and p.active
  loop
    if exists (select 1 from public.notifications where user_id = r.id and kind = 'week_summary' and created_at > now() - interval '5 days') then continue; end if;
    perform private.notify(r.id, 'week_summary', '#/', jsonb_build_object('sessions', r.sessions_n, 'upcoming', r.upcoming_n, 'open', r.open_n), null);
    sent := sent + 1;
  end loop;
  return sent;
end $$;

revoke all on function private.remind_open_visits() from public, anon, authenticated;
revoke all on function private.week_summaries() from public, anon, authenticated;

select cron.schedule('visits-open-reminder', '0 17 * * *', $$ select private.remind_open_visits() $$);
select cron.schedule('doctor-week-summary', '0 7 * * 6', $$ select private.week_summaries() $$);
