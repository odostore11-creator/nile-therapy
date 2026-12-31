-- Catalog contracts only. Rehearse role behavior with synthetic users in isolation.
do $$
declare t regclass; r text; perm text; f regprocedure;
begin
  foreach t in array array['public.messages'::regclass,'public.notifications'::regclass,
    'public.push_subscriptions'::regclass,to_regclass('public.coverage_zones')] loop
    continue when t is null;
    foreach r in array array['anon','authenticated'] loop
      foreach perm in array array['TRUNCATE','TRIGGER','REFERENCES'] loop
        if has_table_privilege(r,t,perm) then raise exception 'Unexpected % on % for %',perm,t,r; end if;
      end loop;
    end loop;
  end loop;
  foreach t in array array['public.profiles'::regclass,'public.tech_payouts'::regclass,
    'public.tech_commission'::regclass] loop
    if not (select relrowsecurity from pg_class where oid=t)
      or not exists(select from pg_policy where polrelid=t and polname='portal_optional_mfa'
        and not polpermissive and polcmd='*' and 'authenticated'::regrole=any(polroles))
      or exists(select from pg_policy where polrelid=t and polpermissive
        and 'authenticated'::regrole=any(polroles) group by polcmd having count(*)>1)
    then raise exception 'Policy regression on %',t; end if;
  end loop;
  if has_column_privilege('authenticated','public.profiles','role','UPDATE')
    or not has_column_privilege('authenticated','public.profiles','full_name','UPDATE')
    then raise exception 'Profile column permissions changed'; end if;
  foreach f in array array['public.doctor_activity()'::regprocedure,'public.open_requests_for_me()'::regprocedure] loop
    if has_function_privilege('anon',f,'EXECUTE') or not has_function_privilege('authenticated',f,'EXECUTE')
      or not exists(select from pg_proc where oid=f and prosecdef and provolatile='s'
        and prosrc like '%private.require_portal_verification()%' and 'search_path=""'=any(proconfig))
    then raise exception 'RPC contract changed for %',f; end if;
  end loop;
end $$;
