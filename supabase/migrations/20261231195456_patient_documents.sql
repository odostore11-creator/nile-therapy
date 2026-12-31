-- The browser never gets a Storage URL. Only the document function handles file bytes.
set local lock_timeout='3s';
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('patient-documents','patient-documents',false,5242880,array['application/pdf','image/jpeg','image/png']);

create table public.patient_documents (
  id uuid primary key,
  patient_id bigint not null references public.patients(id) on delete restrict,
  title text not null check (length(trim(title)) between 1 and 100),
  mime text not null check (mime in ('application/pdf','image/jpeg','image/png')),
  bytes integer not null check (bytes between 1 and 5242880),
  created_at timestamptz not null default now(),
  uploaded_by uuid references public.profiles(id) on delete set null,
  archived boolean not null default false
);
create index patient_documents_list on public.patient_documents(patient_id,archived,created_at desc);
create index patient_documents_uploader on public.patient_documents(uploaded_by);
alter table public.patient_documents enable row level security;
revoke all on public.patient_documents from public,anon,authenticated;
grant select,update(archived) on public.patient_documents to authenticated;
grant select,insert,update,delete on public.patient_documents to service_role;
create policy portal_optional_mfa on public.patient_documents as restrictive for all to authenticated
  using ((select private.portal_verified())) with check ((select private.portal_verified()));
-- Query patients as the caller. The patient's own RLS handles assignment changes and inactivity.
create policy documents_read on public.patient_documents for select to authenticated using (
  (not archived or (select private.is_founder()))
  and exists(select 1 from public.patients p where p.id=patient_id)
);
create policy documents_archive on public.patient_documents for update to authenticated
  using ((select private.is_founder())) with check ((select private.is_founder()));
-- Store only an opaque ID in Storage. No browser policies permit direct object operations.
create policy patient_documents_server_only on storage.objects as restrictive for all to anon,authenticated
  using (bucket_id <> 'patient-documents') with check (bucket_id <> 'patient-documents');

-- Keep active and archived files with the surviving patient. Preserve the existing MFA guard.
CREATE OR REPLACE FUNCTION public.merge_patients(src bigint, dst bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a public.patients; b public.patients;
begin
  perform private.require_portal_verification();
  if not private.is_founder() then raise exception 'Only founders can do this'; end if;
  if src = dst then raise exception 'Pick a different patient'; end if;
  select * into a from public.patients where id = src for update;
  select * into b from public.patients where id = dst for update;
  if a.id is null or b.id is null then raise exception 'Patient not found'; end if;
  -- Keep all care history. Conflicting active plans must be resolved before merging.
  update public.patient_documents set patient_id=dst where patient_id=src;
  update public.patient_care set patient_id = dst where patient_id = src;
  update public.sessions set patient_id = dst where patient_id = src;
  update public.appointments set patient_id = dst where patient_id = src;
  update public.patient_requests set patient_id = dst where patient_id = src;
  update public.patients set phone = case when phone = '' then a.phone else phone end,
         condition = case when condition = '' then a.condition else condition end,
         notes = trim(both E'\n' from notes || case when a.notes <> '' then E'\n' || a.notes else '' end)
   where id = dst;
  delete from public.patients where id = src;
end $function$;
