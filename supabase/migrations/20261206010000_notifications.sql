-- Notifications: one inbox per person (founders, doctors, tech, partners). Shown as a bell with a count and a pop-up.
-- Rows are only ever written by the database itself (triggers and the remind_doctor function below), never directly
-- by a browser, so nobody can fake a notification for someone else. Each person reads, marks read and clears only their own.

create table public.notifications (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  actor_id    uuid references public.profiles(id) on delete set null,
  kind        text not null check (kind ~ '^[a-z_]{2,40}$'),
  link        text not null default '' check (length(link) <= 200),
  data        jsonb not null default '{}'::jsonb check (pg_column_size(data) <= 4000),
  created_at  timestamptz not null default now(),
  read_at     timestamptz
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;
create index notifications_actor_idx on public.notifications (actor_id);

alter table public.notifications enable row level security;
create policy "read own notifications" on public.notifications for select to authenticated
  using (user_id = (select auth.uid()));
create policy "mark own notifications read" on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "clear own notifications" on public.notifications for delete to authenticated
  using (user_id = (select auth.uid()));
grant select, delete on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant all on public.notifications to service_role;

-- Live: the bell hears new rows at once (Realtime applies the policies above, so each person hears only their own).
alter publication supabase_realtime add table public.notifications;

-- ---------- writing notifications ----------
-- One person. Never notifies the person who caused it, nor an inactive account.
create function private.notify(p_user uuid, p_kind text, p_link text, p_data jsonb, p_actor uuid default auth.uid())
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_user is null or p_user is not distinct from p_actor then return; end if;
  if not exists (select 1 from public.profiles where id = p_user and active) then return; end if;
  insert into public.notifications (user_id, actor_id, kind, link, data)
  values (p_user, p_actor, p_kind, coalesce(p_link, ''), coalesce(p_data, '{}'::jsonb));
end $$;

-- Everyone with a role ('admin' = founders, 'tech').
create function private.notify_role(p_role text, p_kind text, p_link text, p_data jsonb, p_actor uuid default auth.uid())
returns void language plpgsql security definer set search_path = ''
as $$
declare r record;
begin
  for r in select id from public.profiles where role = p_role and active loop
    perform private.notify(r.id, p_kind, p_link, p_data, p_actor);
  end loop;
end $$;

create function private.actor_name() returns text language sql stable security definer set search_path = ''
as $$ select coalesce((select full_name from public.profiles where id = auth.uid()), '') $$;

revoke all on function private.notify(uuid, text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function private.notify_role(text, text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function private.actor_name() from public, anon, authenticated;

-- ---------- 1. a founder reminds a doctor (replaces the WhatsApp-only reminder) ----------
-- At most one reminder per founder per doctor per hour, so a double tap doesn't send two.
create function public.remind_doctor(p_doctor uuid, p_days int default null)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_founder() then raise exception 'founders only'; end if;
  if not exists (select 1 from public.profiles where id = p_doctor and role in ('doctor', 'admin') and active) then
    raise exception 'unknown doctor';
  end if;
  if exists (select 1 from public.notifications where user_id = p_doctor and actor_id = auth.uid() and kind = 'remind'
             and created_at > now() - interval '1 hour') then
    return false;
  end if;
  perform private.notify(p_doctor, 'remind', '#/', jsonb_build_object('from', private.actor_name(), 'days', p_days));
  return true;
end $$;
revoke all on function public.remind_doctor(uuid, int) from public, anon;
grant execute on function public.remind_doctor(uuid, int) to authenticated;

-- ---------- 2. notes to the technical team ----------
create function private.notify_tech_notes() returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.notify_role('tech', 'note_new', '#/', jsonb_build_object('from', private.actor_name(), 'text', left(new.body, 140)));
  elsif new.reply is distinct from old.reply and btrim(new.reply) <> '' then
    perform private.notify(new.author_id, 'note_reply', '#/', jsonb_build_object('text', left(new.reply, 140), 'note', left(new.body, 80)));
  elsif new.status is distinct from old.status then
    perform private.notify(new.author_id, 'note_status', '#/', jsonb_build_object('status', new.status, 'note', left(new.body, 80)));
  end if;
  return null;
end $$;
create trigger tech_notes_notify after insert or update on public.tech_notes
  for each row execute function private.notify_tech_notes();

-- ---------- 3. visits: the doctor hears when someone else books, moves, reassigns or cancels their visit ----------
create function private.notify_appointments() returns trigger language plpgsql security definer set search_path = ''
as $$
declare d jsonb;
begin
  d := jsonb_build_object('patient', left(new.patient_name, 80), 'date', new.appt_date, 'time', to_char(new.appt_time, 'HH24:MI'), 'by', private.actor_name());
  if tg_op = 'INSERT' then
    if new.status = 'planned' then perform private.notify(new.doctor_id, 'visit_new', '#/schedule', d); end if;
  elsif new.doctor_id is distinct from old.doctor_id then
    perform private.notify(new.doctor_id, 'visit_new', '#/schedule', d);
    perform private.notify(old.doctor_id, 'visit_removed', '#/schedule', d);
  elsif new.status = 'cancelled' and old.status <> 'cancelled' then
    perform private.notify(new.doctor_id, 'visit_cancelled', '#/schedule', d);
  elsif new.status = 'planned' and (new.appt_date is distinct from old.appt_date or new.appt_time is distinct from old.appt_time) then
    perform private.notify(new.doctor_id, 'visit_moved', '#/schedule', d);
  end if;
  return null;
end $$;
create trigger appointments_notify after insert or update of doctor_id, status, appt_date, appt_time on public.appointments
  for each row execute function private.notify_appointments();

-- ---------- 4. new website booking → founders ----------
create function private.notify_requests() returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.source = 'website' then
    perform private.notify_role('admin', 'booking_new', '#/inbox', jsonb_build_object('patient', left(new.patient_name, 80), 'service', new.service), null);
  end if;
  return null;
end $$;
create trigger patient_requests_notify after insert on public.patient_requests
  for each row execute function private.notify_requests();

-- ---------- 5. referrals: founders hear about new ones, the partner hears when theirs moves on ----------
create function private.notify_referrals() returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.notify_role('admin', 'referral_new', '#/referrals', jsonb_build_object('patient', left(new.patient_name, 80), 'from', private.actor_name()));
  elsif new.status is distinct from old.status then
    perform private.notify(new.partner_id, 'referral_status', '#/mine', jsonb_build_object('patient', left(new.patient_name, 80), 'status', new.status));
  end if;
  return null;
end $$;
create trigger referrals_notify after insert or update of status on public.referrals
  for each row execute function private.notify_referrals();

-- Old notifications go after 90 days.
select cron.schedule('notifications-retention', '30 2 * * *', $$delete from public.notifications where created_at < now() - interval '90 days'$$);
