-- Isolated test fixture only. All changes roll back.
do $$
declare uid uuid:=gen_random_uuid(); snapshot jsonb; blocked boolean; r text;
begin
  if has_function_privilege('anon','public.tech_monitor()','execute') then raise exception 'anon access'; end if;
  insert into auth.users(id) values(uid);
  insert into public.profiles(id,username,role,full_name) values(uid,'monitor_test','tech','Demo');
  perform set_config('request.jwt.claims',json_build_object('sub',uid,'role','authenticated','aal','aal1')::text,true);
  set local role authenticated;
  snapshot:=public.tech_monitor();
  if not (snapshot ?& array['jobs','checked','inbox','push','email']) then raise exception 'Missing checks'; end if;
  if snapshot::text ~ 'endpoint|return_message|command|user_id|recipients|address|demo_secret' then raise exception 'Sensitive details'; end if;
  reset role;
  foreach r in array array['admin','doctor','partner','tech'] loop
    update public.profiles set role=r, active=(r<>'tech') where id=uid;
    set local role authenticated;
    blocked:=false;
    begin perform public.tech_monitor(); exception when insufficient_privilege then blocked:=true; end;
    if not blocked then raise exception 'Unexpected access for role %',r; end if;
    reset role;
  end loop;
  raise exception 'TECH MONITOR ROLE TESTS PASSED';
end $$;
