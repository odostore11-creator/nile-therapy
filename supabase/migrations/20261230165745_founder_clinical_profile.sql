-- Only clinical fields on the authenticated founder's own active profile.
-- Direct profile UPDATE policies remain restricted to other account types.
create function public.update_my_clinical_profile(
  p_title text, p_specialty text, p_phone text, p_area text, p_availability text, p_bio text
) returns void language plpgsql security definer set search_path = ''
as $$
begin
  update public.profiles
     set title = btrim(p_title), specialty = btrim(p_specialty), phone = btrim(p_phone),
         area = btrim(p_area), availability = btrim(p_availability), bio = btrim(p_bio)
   where id = auth.uid() and role = 'admin' and active;
  if not found then
    raise exception 'Active founder required' using errcode = '42501';
  end if;
end $$;

revoke all on function public.update_my_clinical_profile(text,text,text,text,text,text) from public, anon;
grant execute on function public.update_my_clinical_profile(text,text,text,text,text,text) to authenticated;
