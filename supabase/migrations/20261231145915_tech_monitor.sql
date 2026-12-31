-- Read-only tech snapshot. Never return command text, endpoints, user IDs or message data.
create function public.tech_monitor() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare jobs jsonb;
begin
  perform private.require_portal_verification();
  if not coalesce(private.is_tech(),false) then
    raise exception 'Technical team only' using errcode='42501';
  end if;

  begin
    select jsonb_object_agg(j.jobname, jsonb_build_object(
      'active',j.active,'state',r.status,'started',r.start_time,'finished',r.end_time,
      'success',(select max(d.end_time) from cron.job_run_details d
                  where d.jobid=j.jobid and d.status='succeeded')))
    into jobs from cron.job j left join lateral (
      select status,start_time,end_time from cron.job_run_details d where d.jobid=j.jobid
      order by d.runid desc limit 1
    ) r on true
    where j.jobname in ('nile-notify-email','visits-open-reminder','doctor-week-summary',
      'change-log-retention','messages-retention','notifications-retention');
    jobs := coalesce(jobs,'{}'::jsonb);
  exception when insufficient_privilege or undefined_table or invalid_schema_name then
    jobs := null;
  end;

  return jsonb_build_object('checked',now(),'jobs',jobs,
    'email',(select jsonb_build_object(
       'enabled',(select enabled from public.email_settings where id=1),
       'sent',count(*) filter(where status='sent' and updated_at>=now()-interval '24 hours'),
       'failed',count(*) filter(where status='failed' and updated_at>=now()-interval '24 hours'),
       'stuck',count(*) filter(where status='sending' and updated_at<now()-interval '30 minutes'),
       'success',max(updated_at) filter(where status='sent')) from public.email_log),
    'push',(select jsonb_build_object('devices',count(*),'success',max(last_ok_at),
       'delayed',(select count(*) from public.notifications n
          where n.pushed_at is null and n.created_at between now()-interval '24 hours' and now()-interval '5 minutes'
            and exists(select from public.push_subscriptions s where s.user_id=n.user_id and s.created_at<=n.created_at)))
       from public.push_subscriptions),
    'inbox',(select jsonb_build_object('total',count(*) filter(where created_at>=now()-interval '24 hours'),
        'success',max(created_at)) from public.notifications));
end $$;
revoke all on function public.tech_monitor() from public, anon;
grant execute on function public.tech_monitor() to authenticated;
