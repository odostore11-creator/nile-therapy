-- Phone notifications (Web Push) and founder–doctor messages.
--
-- PHONE NOTIFICATIONS: every row in public.notifications (see 20261206010000) is also sent to the person's phones and
-- computers that turned notifications on. The browser saves its push address with push_subscribe(); a trigger wakes the
-- Edge Function send-push, which claims unsent rows with push_claim() and sends them. The signing keys (VAPID) are made
-- by the function itself on first run and kept in Supabase Vault: the private key never leaves the server.
--
-- MESSAGES: one private conversation per pair, where at least one of the two is a founder (founder <-> doctor,
-- founder <-> founder). Sent only through send_message(); each person reads only conversations they are in.

-- ---------- push subscriptions ----------
create table public.push_subscriptions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  endpoint    text not null unique check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  p256dh      text not null check (length(p256dh) between 20 and 200),
  auth        text not null check (length(auth) between 10 and 100),
  lang        text not null default 'ar' check (lang in ('ar', 'en')),
  device      text not null default '' check (length(device) <= 80),
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
create policy "see own devices" on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
grant select on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

-- Saves (or moves to this account) this device's push address. A shared phone that logs in as someone else stops
-- getting the previous person's notifications.
create function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_lang text default 'ar', p_device text default '')
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid() and active) then raise exception 'not allowed'; end if;
  if (select count(*) from public.push_subscriptions where user_id = auth.uid()) >= 10
     and not exists (select 1 from public.push_subscriptions where endpoint = p_endpoint) then
    delete from public.push_subscriptions where id = (select id from public.push_subscriptions where user_id = auth.uid() order by coalesce(last_ok_at, created_at) limit 1);
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, lang, device)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, case when p_lang = 'en' then 'en' else 'ar' end, left(coalesce(p_device, ''), 80))
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
    lang = excluded.lang, device = excluded.device, created_at = now();
end $$;
-- Removes this device (on log out, or when the person turns notifications off).
create function public.push_unsubscribe(p_endpoint text) returns void language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;
revoke all on function public.push_subscribe(text, text, text, text, text) from public, anon;
revoke all on function public.push_unsubscribe(text) from public, anon;
grant execute on function public.push_subscribe(text, text, text, text, text) to authenticated;
grant execute on function public.push_unsubscribe(text) to authenticated;

-- ---------- signing keys (in Vault; written once by send-push) ----------
create function public.push_public_key() returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'vapid_public' limit 1;
$$;
revoke all on function public.push_public_key() from public, anon;
grant execute on function public.push_public_key() to authenticated;

create function public.push_keys() returns table (public_key text, private_key text) language sql stable security definer set search_path = '' as $$
  select (select decrypted_secret from vault.decrypted_secrets where name = 'vapid_public' limit 1),
         (select decrypted_secret from vault.decrypted_secrets where name = 'vapid_private' limit 1);
$$;
create function public.push_store_keys(p_public text, p_private text) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from vault.secrets where name = 'vapid_private') then return false; end if; -- never replaced
  perform vault.create_secret(p_public, 'vapid_public', 'Web Push public key (send-push)');
  perform vault.create_secret(p_private, 'vapid_private', 'Web Push private key (send-push)');
  return true;
end $$;
revoke all on function public.push_keys() from public, anon, authenticated;
revoke all on function public.push_store_keys(text, text) from public, anon, authenticated;
grant execute on function public.push_keys() to service_role;
grant execute on function public.push_store_keys(text, text) to service_role;

-- ---------- sending ----------
alter table public.notifications add column pushed_at timestamptz;
update public.notifications set pushed_at = now(); -- nothing old goes to phones
create index notifications_unpushed_idx on public.notifications (created_at) where pushed_at is null;

-- Claims up to 100 fresh unsent notifications (each is sent once even if two calls overlap), with the person's
-- unread count for the app-icon badge and the sender's username for the picture.
create function public.push_claim() returns table (id bigint, user_id uuid, kind text, link text, data jsonb, created_at timestamptz,
  unread int, actor_username text)
language plpgsql security definer set search_path = '' as $$
begin
  return query
  with c as (
    update public.notifications n set pushed_at = now()
    where n.id in (select x.id from public.notifications x where x.pushed_at is null and x.created_at > now() - interval '15 minutes'
                   order by x.id limit 100 for update skip locked)
    returning n.*
  )
  select c.id, c.user_id, c.kind, c.link, c.data, c.created_at,
    (select count(*)::int from public.notifications u where u.user_id = c.user_id and u.read_at is null),
    (select p.username from public.profiles p where p.id = c.actor_id)
  from c order by c.id;
end $$;
revoke all on function public.push_claim() from public, anon, authenticated;
grant execute on function public.push_claim() to service_role;

create function private.ping_push() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.push_subscriptions where user_id = new.user_id) then
    perform net.http_post(url := 'https://oppjpgaoucigbukvqoqa.supabase.co/functions/v1/send-push',
                          body := '{"reason":"ping"}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb,
                          timeout_milliseconds := 10000);
  end if;
  return null;
exception when others then return null; -- never break the insert
end $$;
create trigger notifications_push after insert on public.notifications
  for each row execute function private.ping_push();

-- A test from the person to themself ("Send me a test").
create function public.push_test() returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  if exists (select 1 from public.notifications where user_id = auth.uid() and kind = 'push_test' and created_at > now() - interval '20 seconds') then
    raise exception 'wait a moment';
  end if;
  insert into public.notifications (user_id, actor_id, kind, link, data) values (auth.uid(), null, 'push_test', '', '{}'::jsonb);
end $$;
revoke all on function public.push_test() from public, anon;
grant execute on function public.push_test() to authenticated;

-- ---------- messages ----------
create table public.messages (
  id            bigint generated always as identity primary key,
  sender_id     uuid not null references public.profiles(id) on delete cascade,
  recipient_id  uuid not null references public.profiles(id) on delete cascade,
  body          text not null check (length(btrim(body)) between 1 and 2000),
  created_at    timestamptz not null default now(),
  read_at       timestamptz,
  check (sender_id <> recipient_id)
);
create index messages_pair_idx on public.messages (sender_id, recipient_id, created_at desc);
create index messages_unread_idx on public.messages (recipient_id) where read_at is null;
alter table public.messages enable row level security;
create policy "read own conversations" on public.messages for select to authenticated
  using (sender_id = (select auth.uid()) or recipient_id = (select auth.uid()));
grant select on public.messages to authenticated;
grant all on public.messages to service_role;
alter publication supabase_realtime add table public.messages;

-- Who may talk: two different active founders/doctors, at least one of them a founder.
create function private.can_message(a uuid, b uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select a is not null and b is not null and a <> b
    and (select count(*) from public.profiles where id in (a, b) and active and role in ('admin', 'doctor')) = 2
    and exists (select 1 from public.profiles where id in (a, b) and role = 'admin');
$$;
revoke all on function private.can_message(uuid, uuid) from public, anon, authenticated;

create function public.send_message(p_to uuid, p_body text) returns public.messages
language plpgsql security definer set search_path = '' as $$
declare m public.messages; b text := btrim(coalesce(p_body, ''));
begin
  if not private.can_message(auth.uid(), p_to) then raise exception 'not allowed'; end if;
  if b = '' or length(b) > 2000 then raise exception 'message is empty or too long'; end if;
  if (select count(*) from public.messages where sender_id = auth.uid() and created_at > now() - interval '1 minute') >= 30 then
    raise exception 'too many messages, wait a minute';
  end if;
  insert into public.messages (sender_id, recipient_id, body) values (auth.uid(), p_to, b) returning * into m;
  perform private.notify(p_to, 'message', '#/messages/' || auth.uid(),
    jsonb_build_object('from', private.actor_name(), 'text', left(b, 140), 'sender', auth.uid()));
  return m;
end $$;
revoke all on function public.send_message(uuid, text) from public, anon;
grant execute on function public.send_message(uuid, text) to authenticated;

-- Opening a conversation marks what the other person sent as read (and clears its message notifications).
create function public.read_messages(p_with uuid) returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.messages set read_at = now() where recipient_id = auth.uid() and sender_id = p_with and read_at is null;
  get diagnostics n = row_count;
  update public.notifications set read_at = now()
    where user_id = auth.uid() and kind = 'message' and read_at is null and data->>'sender' = p_with::text;
  return n;
end $$;
revoke all on function public.read_messages(uuid) from public, anon;
grant execute on function public.read_messages(uuid) to authenticated;

-- The people this person can message, with the last message and how many are unread. Newest conversation first.
create function public.message_contacts() returns table (id uuid, username text, full_name text, role text, title text,
  last_body text, last_at timestamptz, last_mine boolean, last_read boolean, unread int)
language sql stable security definer set search_path = '' as $$
  select p.id, p.username, p.full_name, p.role, p.title, l.body, l.created_at, l.sender_id = auth.uid(), l.read_at is not null,
    (select count(*)::int from public.messages u where u.sender_id = p.id and u.recipient_id = auth.uid() and u.read_at is null)
  from public.profiles p
  left join lateral (select m.body, m.created_at, m.sender_id, m.read_at from public.messages m
                     where (m.sender_id = auth.uid() and m.recipient_id = p.id) or (m.sender_id = p.id and m.recipient_id = auth.uid())
                     order by m.created_at desc limit 1) l on true
  where private.can_message(auth.uid(), p.id)
  order by l.created_at desc nulls last, p.role, p.full_name;
$$;
revoke all on function public.message_contacts() from public, anon;
grant execute on function public.message_contacts() to authenticated;

-- Messages are kept for one year.
select cron.schedule('messages-retention', '40 2 * * *', $$delete from public.messages where created_at < now() - interval '365 days'$$);
