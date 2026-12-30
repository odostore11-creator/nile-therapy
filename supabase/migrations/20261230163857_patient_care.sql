-- Internal care records. No charges, visit creation, notifications or outbound contact.
create table public.patient_care (
  id uuid primary key default gen_random_uuid(),
  patient_id bigint not null references public.patients(id) on delete restrict,
  kind text not null check (kind in ('plan','followup')),
  doctor_id uuid references public.profiles(id),
  title text not null check (length(btrim(title)) between 1 and 200),
  notes text not null default '' check (length(notes) <= 1500),
  start_date date,
  session_target integer check (session_target between 1 and 999),
  weekly integer check (weekly between 1 and 7),
  due_date date not null,
  closed_on date,
  outcome text not null default '' check (length(outcome) <= 1000),
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'plan' and doctor_id is not null and start_date is not null
            and session_target is not null and due_date >= start_date)
      or (kind = 'followup' and doctor_id is null and start_date is null and session_target is null and weekly is null)),
  check (closed_on is not null or outcome = '')
);
create index patient_care_patient on public.patient_care(patient_id,created_at desc,id);
create index patient_care_doctor on public.patient_care(doctor_id);
create index patient_care_author on public.patient_care(created_by);
create index patient_care_due on public.patient_care(due_date,id) where closed_on is null;
create unique index patient_care_active_plan on public.patient_care(patient_id,doctor_id)
  where kind = 'plan' and closed_on is null;

create trigger patient_care_touch before update on public.patient_care
  for each row execute function private.touch_updated_at();

alter table public.patient_care enable row level security;
revoke all on public.patient_care from public, anon, authenticated;
grant select on public.patient_care to authenticated;
grant insert (id,patient_id,kind,doctor_id,title,notes,start_date,session_target,weekly,due_date)
  on public.patient_care to authenticated;
grant update (title,notes,start_date,session_target,weekly,due_date,closed_on,outcome)
  on public.patient_care to authenticated;

create policy "Founders and the patient's assigned plan doctor" on public.patient_care
  for select to authenticated using (
    (select private.is_founder()) or
    (kind = 'plan' and doctor_id = (select auth.uid()) and (select private.is_active_doctor())
     and patient_id in (select id from public.patients))
  );
create policy "Founders create care records" on public.patient_care
  for insert to authenticated with check (
    (select private.is_founder()) and created_by = (select auth.uid())
    and (doctor_id is null or exists (select 1 from public.profiles p
      where p.id = doctor_id and p.active and p.role in ('admin','doctor')))
  );
create policy "Founders revise or close open records" on public.patient_care
  for update to authenticated using ((select private.is_founder()) and closed_on is null)
  with check ((select private.is_founder()));

alter publication supabase_realtime add table public.patient_care;

-- Founders merge two records of the same person: everything moves to the one kept, the other is removed.
create or replace function public.merge_patients(src bigint, dst bigint) returns void
language plpgsql security definer set search_path = ''
as $$
declare a public.patients; b public.patients;
begin
  if not private.is_founder() then raise exception 'Only founders can do this'; end if;
  if src = dst then raise exception 'Pick a different patient'; end if;
  select * into a from public.patients where id = src for update;
  select * into b from public.patients where id = dst for update;
  if a.id is null or b.id is null then raise exception 'Patient not found'; end if;
  -- Keep all care history. Conflicting active plans must be resolved before merging.
  update public.patient_care set patient_id = dst where patient_id = src;
  update public.sessions set patient_id = dst where patient_id = src;
  update public.appointments set patient_id = dst where patient_id = src;
  update public.patient_requests set patient_id = dst where patient_id = src;
  update public.patients set phone = case when phone = '' then a.phone else phone end,
         condition = case when condition = '' then a.condition else condition end,
         notes = trim(both E'\n' from notes || case when a.notes <> '' then E'\n' || a.notes else '' end)
   where id = dst;
  delete from public.patients where id = src;
end $$;
revoke all on function public.merge_patients(bigint, bigint) from public, anon;
grant execute on function public.merge_patients(bigint, bigint) to authenticated;
