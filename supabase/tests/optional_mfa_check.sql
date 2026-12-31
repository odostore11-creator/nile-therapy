-- Read-only coverage check after deploying or replacing an RPC.
do $$
begin
  if exists (
    select 1 from pg_class c
    where c.relkind in ('r','p') and c.relrowsecurity
      and (c.relnamespace='public'::regnamespace or c.oid='storage.objects'::regclass)
      and not exists (
        select from pg_policy p where p.polrelid=c.oid and p.polname='portal_optional_mfa'
          and not p.polpermissive and p.polcmd='*' and p.polroles=array['authenticated'::regrole::oid]
          and pg_get_expr(p.polqual,c.oid) like '%portal_verified()%'
          and pg_get_expr(p.polwithcheck,c.oid) like '%portal_verified()%'
      )
  ) then raise exception 'Missing restrictive MFA policy'; end if;
  if exists (
    select from pg_proc p where pronamespace='public'::regnamespace and p.prokind='f'
      and p.prosecdef and has_function_privilege('authenticated',p.oid,'execute')
      and p.prosrc not like '%private.require_portal_verification();%'
  ) then raise exception 'Missing MFA check on a privileged RPC'; end if;
  if not private.portal_verified() then raise exception 'Unexpected challenge without a factor'; end if;
end $$;
