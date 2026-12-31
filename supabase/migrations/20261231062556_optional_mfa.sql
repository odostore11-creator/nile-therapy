-- Add a restriction only. Existing role policies and RPC grants remain authoritative.
-- Check the caller's current factors even for tokens issued before enrollment.
create function private.portal_verified() returns boolean
language sql stable security definer set search_path = '' as $$
  -- Revoked sessions must stay revoked after a lost factor is removed.
  -- Internal jobs without a user are still subject to their existing permissions.
  select auth.uid() is null or (
    -- SQL fixtures and legacy claims can lack a session ID. They still need MFA if enrolled.
    (auth.jwt()->>'session_id' is null or exists (select from auth.sessions
            where user_id = auth.uid() and id = (auth.jwt()->>'session_id')::uuid))
    and ((auth.jwt()->>'aal') is not distinct from 'aal2'
         or not exists (select from auth.mfa_factors
                        where user_id = auth.uid() and status = 'verified'))
  )
$$;
revoke all on function private.portal_verified() from public, anon;
grant execute on function private.portal_verified() to authenticated;

-- Include tables with no permissive policies. This does not grant them access.
do $$
declare t record;
begin
  for t in select c.oid::regclass as relation from pg_class c
    where c.relkind in ('r','p') and c.relrowsecurity
      and (c.relnamespace = 'public'::regnamespace or c.oid = 'storage.objects'::regclass)
  loop
    execute format('create policy portal_optional_mfa on %s as restrictive for all to authenticated
      using ((select private.portal_verified())) with check ((select private.portal_verified()))', t.relation);
  end loop;
end $$;

-- Definer functions run as the owner and can bypass table policies.
create function private.require_portal_verification() returns void
language plpgsql stable security invoker set search_path = '' as $$
begin
  if not private.portal_verified() then
    raise exception 'Authenticator verification required' using errcode = '42501';
  end if;
end $$;
revoke all on function private.require_portal_verification() from public, anon, authenticated;

-- Keep identities, dependencies, grants and hosted-only fixes (including set_request_zone).
-- Fail on unknown shapes. Future CREATE OR REPLACE statements must retain this check.
do $$
declare f record; guarded text;
begin
  for f in select p.oid, p.proname, p.prosrc, l.lanname, pg_get_functiondef(p.oid) as ddl
    from pg_proc p join pg_language l on l.oid=p.prolang
    where p.pronamespace='public'::regnamespace and p.prokind='f' and p.prosecdef
      and has_function_privilege('authenticated',p.oid,'execute')
  loop
    if f.lanname='plpgsql' and f.prosrc ~* '^[[:space:]]*(declare\M|begin\M)' then
      guarded := regexp_replace(f.prosrc, '^([ \t]*begin)\M',
        E'\\1\n  perform private.require_portal_verification();', 'in');
    elsif f.lanname='sql' and f.prosrc ~* '^[[:space:]]*(select|with|delete)\M' then
      guarded := E'select private.require_portal_verification();\n' || f.prosrc;
    else
      raise exception 'Review MFA guard for %',f.proname;
    end if;
    if guarded = f.prosrc or strpos(f.ddl,f.prosrc)=0 then
      raise exception 'Could not guard %', f.proname;
    end if;
    execute replace(f.ddl, f.prosrc, guarded);
  end loop;
end $$;
