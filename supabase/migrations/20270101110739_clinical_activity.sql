-- Keep the dashboard's doctor_activity contract unchanged.
create function public.clinical_activity() returns table (
  id uuid, full_name text, active boolean, last_seen timestamptz, last_sign_in timestamptz,
  sessions_7d bigint, sessions_30d bigint, avg_delay_days numeric, late_30d bigint, open_visits bigint,
  last_session date, active_days_30d bigint, role text)
language sql stable security definer set search_path = '' as $$
  select private.require_portal_verification();
  select p.id,p.full_name,p.active,a.last_seen,u.last_sign_in_at,
    stats.week_count,stats.month_count,stats.delay,stats.late,
    (select count(*) from public.appointments ap where ap.doctor_id=p.id
      and ap.status='planned' and ap.appt_date<current_date),
    (select max(s.session_date) from public.sessions s where s.doctor_id=p.id),a.days,p.role::text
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
  where (select private.is_founder()) and p.role in ('doctor','admin')
  order by p.active desc,p.full_name
$$;
revoke all on function public.clinical_activity() from public,anon;
grant execute on function public.clinical_activity() to authenticated;
