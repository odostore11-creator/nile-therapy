-- Only session logging. No changes to patient documents, staff files, routing or scheduled addresses.
create table private.session_capture_policy (
 singleton boolean primary key default true check(singleton),
 required boolean not null default false
);
insert into private.session_capture_policy default values;
alter table private.session_capture_policy enable row level security;
revoke all on private.session_capture_policy from public,anon,authenticated;

create function public.session_upload_rule(wanted boolean default null, previous boolean default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform private.require_portal_verification();
 if auth.uid() is null or not coalesce(private.is_tech() or private.is_active_doctor() or private.is_founder(),false)
 then raise insufficient_privilege; end if;
 if wanted is not null then
   if private.is_tech() is not true then raise insufficient_privilege; end if;
   update private.session_capture_policy set required=wanted where required=previous;
   if not found then raise exception 'Refresh setting'; end if;
 end if;
 return (select required from private.session_capture_policy);
end $$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values('session-files','session-files',false,5242880,array['image/jpeg','image/png','image/webp','application/pdf']);
create table public.session_attachments(
 session_id bigint primary key references public.sessions(id) on delete cascade,
 object_key text unique not null
);
alter table public.session_attachments enable row level security;
revoke all on public.session_attachments from public,anon,authenticated;
grant select on public.session_attachments to authenticated;
create policy portal_optional_mfa on public.session_attachments as restrictive for all to authenticated
 using ((select private.portal_verified())) with check ((select private.portal_verified()));
create policy session_attachment_read on public.session_attachments for select to authenticated
 using ((select private.portal_verified()) and exists(
 select from public.sessions s where s.id=session_id and
 ((select private.is_founder()) or ((select private.is_active_doctor()) and s.doctor_id=(select auth.uid())))));
create policy session_file_upload on storage.objects for insert to authenticated with check (
 bucket_id='session-files' and (select private.portal_verified()) and
 ((select private.is_founder()) or (select private.is_active_doctor())) and
 name ~ ('^'||(select auth.uid())::text||'/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'));
create policy session_file_read on storage.objects for select to authenticated
 using(bucket_id='session-files' and exists(select from public.session_attachments a where a.object_key=storage.objects.name));

-- The API sets request.path. Reject legacy REST writes that skip capture, keeping the validated
-- founder spreadsheet RPC and internal recovery operations separate from manual logs.
create policy capture_manual_sessions on public.sessions as restrictive for insert to authenticated
 with check (coalesce(current_setting('request.path',true),'') in ('','/rpc/import_sessions')
   or current_setting('nile.capture',true)='yes');

-- Completion from a booked visit has no client reference by default. Give attached
-- visits a stable reference so founder history can reconnect the original private object.
create table private.deleted_session_uploads(
 ref uuid primary key, doctor uuid not null, object_key text unique not null
);
alter table private.deleted_session_uploads enable row level security;
revoke all on private.deleted_session_uploads from public,anon,authenticated;
create function private.session_file_history() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then
   insert into private.deleted_session_uploads(ref,doctor,object_key)
    select old.client_ref,old.doctor_id,a.object_key from public.session_attachments a where a.session_id=old.id;
   return old;
 end if;
 if new.client_ref is null and current_setting('nile.capture',true)='yes'
   and nullif(current_setting('nile.session_file',true),'') is not null then new.client_ref:=gen_random_uuid(); end if;
 return new;
end $$;
revoke all on function private.session_file_history() from public,anon,authenticated;
create trigger session_file_history before insert or delete on public.sessions
 for each row execute function private.session_file_history();

create function private.bind_session_attachment() returns trigger language plpgsql security definer set search_path='' as $$
declare k text:=nullif(current_setting('nile.session_file',true),'');
begin
 if current_setting('nile.capture',true) is distinct from 'yes' then
   if private.is_founder() and new.client_ref is not null and
      coalesce(current_setting('request.path',true),'') in ('','/rpc/restore_portal_record') then
     delete from private.deleted_session_uploads where ref=new.client_ref and doctor=new.doctor_id returning object_key into k;
     if found then insert into public.session_attachments values(new.id,k); end if;
   end if;
   return new;
 end if;
 if k is null then
   if (select required from private.session_capture_policy) then raise exception 'SESSION_FILE_REQUIRED'; end if;
 else
   if not exists(select from storage.objects o where o.bucket_id='session-files' and o.name=k
     and o.owner_id=auth.uid()::text and split_part(k,'/',1)=auth.uid()::text)
   then raise exception 'SESSION_FILE_INVALID'; end if;
   insert into public.session_attachments values(new.id,k);
 end if;
 return new;
end $$;
revoke all on function private.bind_session_attachment() from public,anon,authenticated;
create trigger bind_session_attachment after insert on public.sessions
 for each row execute function private.bind_session_attachment();

create function public.log_session_visit(entry jsonb, visit bigint default null, attachment text default null,
 price_input integer default null, commission_input integer default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare s public.sessions; sid bigint; coords text[]; result jsonb;
begin
 if auth.uid() is null or private.portal_verified() is not true or not coalesce(private.is_active_doctor() or private.is_founder(),false)
 then raise insufficient_privilege; end if;
 s:=jsonb_populate_record(null::public.sessions,entry);
 if visit is not null and not exists(select from public.appointments a where a.id=visit
   and coalesce(nullif(a.session_type,''),'Home visit')=s.session_type for update)
 then raise exception 'Visit changed'; end if;
 if s.session_type is distinct from 'Online' then
   coords:=regexp_match(s.location_url,'^https://www\.google\.com/maps\?q=(-?[0-9]{1,2}\.[0-9]{6}),(-?[0-9]{1,3}\.[0-9]{6})$');
   if coords is null or abs(coords[1]::numeric)>90 or abs(coords[2]::numeric)>180 then raise exception 'SESSION_GPS_REQUIRED'; end if;
 end if;
 perform set_config('nile.capture','yes',true);
 perform set_config('nile.session_file',coalesce(attachment,''),true);
 if visit is not null then
   sid:=public.complete_appointment(visit,s.patient_name,s.location,s.session_date,s.session_time,s.session_type,s.duration_min,s.notes,s.location_url);
 elsif private.is_founder() then
   result:=public.record_founder_session(entry,price_input,commission_input);
   sid:=(result->>'id')::bigint;
 else
   if s.doctor_id is distinct from auth.uid() or s.client_ref is null then raise insufficient_privilege; end if;
   insert into public.sessions(doctor_id,patient_id,patient_name,location,location_url,session_date,session_time,session_type,duration_min,notes,client_ref)
    values(s.doctor_id,s.patient_id,s.patient_name,s.location,coalesce(s.location_url,''),s.session_date,s.session_time,s.session_type,s.duration_min,coalesce(s.notes,''),s.client_ref)
    on conflict(client_ref) where client_ref is not null do nothing returning id into sid;
   if sid is null then select id into strict sid from public.sessions where client_ref=s.client_ref and doctor_id=auth.uid() and patient_id is not distinct from s.patient_id; end if;
 end if;
 perform set_config('nile.capture','',true);
 perform set_config('nile.session_file','',true);
 return jsonb_build_object('id',sid);
end $$;
revoke all on function public.session_upload_rule(boolean,boolean), public.log_session_visit(jsonb,bigint,text,integer,integer) from public,anon;
grant execute on function public.session_upload_rule(boolean,boolean), public.log_session_visit(jsonb,bigint,text,integer,integer) to authenticated;
