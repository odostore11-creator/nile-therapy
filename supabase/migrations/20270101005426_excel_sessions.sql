set local lock_timeout='3s';
alter table public.patient_documents drop constraint patient_documents_mime_check,
 add constraint patient_documents_mime_check check (mime in ('application/pdf','image/jpeg','image/png',
 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
update storage.buckets set allowed_mime_types=array_append(allowed_mime_types,
 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
 where id='patient-documents' and not public;

-- Dry run and commit take the same path. No privilege elevation or direct fee writes.
create function public.import_sessions(entries jsonb, commit_batch boolean default false)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare item jsonb; s public.sessions; seen text[]:='{}'; conflicts integer[]:='{}';
 k text; n integer:=0; price int; commission int;
begin
 if private.is_founder() is not true or private.portal_verified() is not true then
   raise insufficient_privilege;
 end if;
 if entries is null or jsonb_typeof(entries)<>'array' or jsonb_array_length(entries) not between 1 and 200 then
   raise exception 'Invalid batch';
 end if;
 -- Serialize imports so concurrent double submissions cannot pass both checks.
 if commit_batch then perform pg_advisory_xact_lock(80406,1); end if;
 for item in select value from jsonb_array_elements(entries) loop
   n:=n+1;
   s:=jsonb_populate_record(null::public.sessions,item);
   price:=(item->>'price')::int; commission:=(item->>'commission')::int;
   if s.client_ref is null or s.session_date is null or s.session_date>(now() at time zone 'Africa/Cairo')::date
     or s.session_time is null or s.session_time>=time '24:00' or extract(second from s.session_time)<>0
     or coalesce(s.duration_min,0) not between 1 and 600 or nullif(trim(s.location),'') is null
     or coalesce(s.session_type,'') not in ('Home visit','Online','Clinic')
     or price not between 0 and 1000000 or commission not between 0 and 1000000
     or not exists(select from public.profiles where id=s.doctor_id and active and role in ('admin','doctor') and full_name=item->>'doctor_name')
     or not exists(select from public.patients where id=s.patient_id and full_name=s.patient_name)
     then raise exception 'Invalid session'; end if;
   k:=concat_ws('/',s.patient_id,s.doctor_id,s.session_date,s.session_time);
   if k=any(seen) or s.client_ref::text=any(seen) or exists(select from public.sessions a where a.client_ref=s.client_ref or
      (a.doctor_id=s.doctor_id and a.session_date=s.session_date and
       (a.patient_id=s.patient_id or (a.patient_id is null and lower(a.patient_name)=lower(s.patient_name))) and
       (a.session_time is null or a.session_time=s.session_time))) then
     conflicts:=array_append(conflicts,n);
   end if;
   seen:=array_append(array_append(seen,k),s.client_ref::text);
 end loop;
 if commit_batch and cardinality(conflicts)=0 then
   for item in select value from jsonb_array_elements(entries) loop
     perform public.record_founder_session(item,(item->>'price')::integer,(item->>'commission')::integer);
   end loop;
   return jsonb_build_object('saved',n,'duplicates',conflicts);
 end if;
 return jsonb_build_object('saved',0,'duplicates',conflicts);
end $$;
revoke all on function public.import_sessions(jsonb,boolean) from public,anon;
grant execute on function public.import_sessions(jsonb,boolean) to authenticated;
