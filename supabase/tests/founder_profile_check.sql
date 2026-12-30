-- Self-rolling test for the isolated database fixture.
do $$
declare
  founder public.profiles;
  other_founder public.profiles;
  doc uuid;
  target uuid;
begin
  select * into strict founder from public.profiles where username='abdurrahman';
  select * into strict other_founder from public.profiles where username='founder2';
  select id into strict doc from public.profiles where username='dr.mona';
  if has_function_privilege('anon','public.update_my_clinical_profile(text,text,text,text,text,text)','execute')
    then raise exception 'Anonymous access'; end if;
  perform set_config('request.jwt.claims',json_build_object('sub',founder.id)::text,true);
  set local role authenticated;
  perform public.update_my_clinical_profile(' PT ','Neuro','010','West','AM','About');
  if not exists(select from public.profiles where id=founder.id and full_name=founder.full_name
    and role='admin' and username=founder.username and active and title='PT' and specialty='Neuro'
    and phone='010' and area='West' and availability='AM' and bio='About')
    then raise exception 'Self edit mismatch'; end if;
  update public.profiles set active=false where id in (founder.id,other_founder.id);
  if found then raise exception 'Founder deactivation allowed'; end if;
  update public.profiles set specialty='other' where id=other_founder.id;
  if found or not exists(select from public.profiles where id=other_founder.id and specialty=other_founder.specialty)
    then raise exception 'Other founder changed'; end if;
  reset role;
  update public.profiles set active=false where id=other_founder.id;
  foreach target in array array[doc,other_founder.id] loop
    perform set_config('request.jwt.claims',json_build_object('sub',target)::text,true);
    set local role authenticated;
    begin
      perform public.update_my_clinical_profile('','','','','','');
      raise exception 'Non-founder or inactive account allowed';
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
  raise exception 'FOUNDER PROFILE CHECKS PASSED';
end $$;
