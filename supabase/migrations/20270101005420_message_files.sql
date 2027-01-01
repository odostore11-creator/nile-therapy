-- File metadata travels with messages. Bytes are fetched only on explicit download.
set local lock_timeout='3s';
alter table public.messages add column file_name text, add column file_bytes integer,
  add column file_ref uuid;
create unique index message_file_retry on public.messages(sender_id,file_ref) where file_ref is not null;

-- No Storage links. Cleanup follows the existing message retention job and account cascades.
create table private.message_files (
  message_id bigint primary key references public.messages(id) on delete cascade,
  content bytea not null check (octet_length(content) between 1 and 5242880)
);
revoke all on private.message_files from public,anon,authenticated;
alter table private.message_files enable row level security;

create function public.send_message_file(p_to uuid,p_body text,p_name text,p_content text,p_ref uuid)
returns public.messages language plpgsql security definer set search_path='' as $$
declare m public.messages; me uuid:=auth.uid(); b text:=btrim(coalesce(p_body,'')); raw bytea; ext text;
begin
  perform private.require_portal_verification();
  if not private.can_message(me,p_to) then raise exception 'not allowed' using errcode='42501'; end if;
  if p_ref is null or p_name is null or length(p_name) not between 3 and 150
    or p_name ~ '[[:cntrl:]/\\:*?"<>|]' or p_name ~ U&'[\202A-\202E\2066-\2069]'
    or p_name !~* '^.+\.(pdf|png|jpe?g|docx|xlsx|pptx|txt|csv)$'
    or length(b)>2000 or p_content is null or octet_length(p_content)>6990508 then
    raise exception 'invalid attachment';
  end if;
  if b='' then b:='📎'; end if;
  select * into m from public.messages where sender_id=me and file_ref=p_ref;
  if found then
    if m.recipient_id<>p_to or m.file_name<>p_name or m.body<>b then raise exception 'invalid retry'; end if;
    return m;
  end if;
  if (select count(*) from public.messages where sender_id=me and created_at>now()-interval '1 minute')>=30
    then raise exception 'too many messages, wait a minute'; end if;
  raw:=decode(p_content,'base64');
  ext:=lower(substring(p_name from '[^.]+$'));
  if octet_length(raw) not between 1 and 5242880 or not (case
    when ext='pdf' then substr(raw,1,5)=decode('255044462d','hex')
    when ext='png' then substr(raw,1,8)=decode('89504e470d0a1a0a','hex')
    when ext in ('jpg','jpeg') then substr(raw,1,3)=decode('ffd8ff','hex')
    when ext in ('xlsx','docx','pptx') then substr(raw,1,4)=decode('504b0304','hex')
    else position(decode('00','hex') in raw)=0 end)
    then raise exception 'invalid attachment'; end if;
  insert into public.messages(sender_id,recipient_id,body,file_name,file_bytes,file_ref)
    values(me,p_to,b,p_name,octet_length(raw),p_ref)
    on conflict (sender_id,file_ref) where file_ref is not null do nothing returning * into m;
  if not found then
    select * into strict m from public.messages where sender_id=me and file_ref=p_ref
      and recipient_id=p_to and file_name=p_name and body=b;
    return m;
  end if;
  insert into private.message_files(message_id,content) values(m.id,raw);
  perform private.notify(p_to,'message','#/messages/'||me,
    jsonb_build_object('from',private.actor_name(),'text','📎','sender',me));
  return m;
end $$;

create function public.download_message_file(p_message bigint) returns text
language plpgsql stable security definer set search_path='' as $$
declare payload text;
begin
  perform private.require_portal_verification();
  select encode(f.content,'base64') into payload
    from public.messages m join private.message_files f on f.message_id=m.id
    where m.id=p_message and auth.uid() in (m.sender_id,m.recipient_id)
      and private.can_message(m.sender_id,m.recipient_id);
  if payload is null then raise exception 'not allowed' using errcode='42501'; end if;
  return payload;
end $$;
revoke all on function public.send_message_file(uuid,text,text,text,uuid),public.download_message_file(bigint) from public,anon;
grant execute on function public.send_message_file(uuid,text,text,text,uuid),public.download_message_file(bigint) to authenticated;
