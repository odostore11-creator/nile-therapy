-- Placeholder identities referenced by the existing SQL tests. No passwords.
do $$declare uname text; uid uuid;begin foreach uname in array array['abdurrahman','founder2','founder3','dr.mona','dr.karim','dr.salma','dr.youssef'] loop
 uid=gen_random_uuid(); insert into auth.users(id) values(uid);
 insert into public.profiles(id,username,full_name,role,active) values(uid,uname,uname,case when uname like 'dr.%' then 'doctor' else 'admin' end,true);
end loop;end$$;
insert into public.sessions(doctor_id,patient_name,location,session_date,location_url)
select id,'Demo','Place',current_date-90,'https://example.invalid' from public.profiles where role='doctor';
