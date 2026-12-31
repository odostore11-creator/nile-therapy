-- Run atomically only before anyone enrolls. Keep the MFA-capable client during recovery.
do $$
declare f record; original text;
begin
  if exists (select from auth.mfa_factors where status='verified') then
    raise exception 'Keep MFA enforcement in place while verified factors exist';
  end if;
  for f in select p.prosrc,pg_get_functiondef(p.oid) as ddl from pg_proc p
    where p.pronamespace='public'::regnamespace and p.prokind='f' and p.prosecdef
      and p.prosrc like '%private.require_portal_verification();%'
  loop
    original := replace(replace(f.prosrc,
      E'\n  perform private.require_portal_verification();',''),
      E'select private.require_portal_verification();\n','');
    if original=f.prosrc then raise exception 'Review modified guard before rollback'; end if;
    execute replace(f.ddl,f.prosrc,original);
  end loop;
  for f in select polrelid::regclass as relation from pg_policy
    where polname='portal_optional_mfa'
  loop
    execute format('drop policy portal_optional_mfa on %s',f.relation);
  end loop;
  drop function private.require_portal_verification();
  drop function private.portal_verified();
end $$;
