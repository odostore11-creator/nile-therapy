-- Local stand-ins for Supabase services. No scheduler, HTTP client or secret store.
create role authenticated; create role anon; create role service_role bypassrls;
create schema auth; create schema extensions; create schema storage; create schema cron; create schema vault; create schema net;
create table auth.users(id uuid primary key,last_sign_in_at timestamptz,email text);create table auth.sessions(user_id uuid,id uuid default gen_random_uuid());
create table auth.mfa_factors(user_id uuid,status text);
create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
create function auth.role() returns text language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role'$$;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,owner uuid,owner_id text);alter table storage.objects enable row level security;
grant usage on schema auth,storage,extensions to authenticated,service_role,anon;grant all on storage.objects to authenticated;
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;

create table cron.job(jobid bigint generated always as identity,jobname text unique,active boolean default true);
create table cron.job_run_details(jobid bigint,runid bigint,start_time timestamptz,end_time timestamptz,status text,return_message text);
create function cron.schedule(text,text,text) returns integer language sql as $$
  insert into cron.job(jobname) values ($1) returning jobid::int
$$;
create table vault.decrypted_secrets(name text,decrypted_secret text);
create publication supabase_realtime;
set search_path=public,extensions;
