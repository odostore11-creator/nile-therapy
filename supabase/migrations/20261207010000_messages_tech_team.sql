-- Messages: the technical team joins the chat. Anyone (founders, doctors, partners) can message the technical team,
-- and the technical team can message any of them. Founders <-> doctors / founders stay as before; doctors still can't
-- message each other, and partners talk only with the technical team.
create or replace function private.can_message(a uuid, b uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select a is not null and b is not null and a <> b
    and (select count(*) from public.profiles where id in (a, b) and active and role in ('admin', 'doctor', 'tech', 'partner')) = 2
    and (
      -- a founder with a founder or a doctor
      ((select count(*) from public.profiles where id in (a, b) and role = 'admin') >= 1
        and (select count(*) from public.profiles where id in (a, b) and role in ('admin', 'doctor')) = 2)
      -- the technical team with anyone
      or exists (select 1 from public.profiles where id in (a, b) and role = 'tech')
    );
$$;
revoke all on function private.can_message(uuid, uuid) from public, anon, authenticated;
