-- Planning boundaries and assignments never modify zone_at or private.route_request.
create table private.zone_plans(
 code text primary key references public.coverage_zones(code) on delete cascade,
 shape jsonb not null, rev bigint not null default 1,
 updated_at timestamptz not null default now(), updated_by uuid references public.profiles(id) on delete set null
);
create table private.clinician_zones(
 clinician uuid references public.profiles(id) on delete cascade,
 code text references public.coverage_zones(code) on delete cascade,
 primary key(clinician,code)
);
alter table private.zone_plans enable row level security;
alter table private.clinician_zones enable row level security;
revoke all on private.zone_plans,private.clinician_zones from public,anon,authenticated;

create function public.zone_planning() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 perform private.require_portal_verification();
 if private.is_founder() is not true then raise insufficient_privilege; end if;
 return (select coalesce(jsonb_agg(to_jsonb(z)||jsonb_build_object('shape',coalesce(p.shape,z.shape),'rev',coalesce(p.rev,0),
 'team',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'name',d.full_name)) from private.clinician_zones c
 join public.profiles d on d.id=c.clinician and d.role in ('doctor','admin') where c.code=z.code),'[]'::jsonb)) order by z.sort),'[]'::jsonb)
 from public.coverage_zones z left join private.zone_plans p using(code));
end $$;

create function public.edit_zone_plan(zone text, coords jsonb, expected bigint) returns void
language plpgsql security definer set search_path='' as $$
declare g extensions.geometry;
begin
 perform private.require_portal_verification();
 if private.is_founder() is not true then raise insufficient_privilege; end if;
 if coords is null or jsonb_typeof(coords)<>'array' or length(coords::text)>500000 then raise exception 'Invalid boundary'; end if;
 g:=extensions.st_geomfromgeojson(jsonb_build_object('type','MultiPolygon','coordinates',coords)::text);
 if g is null or extensions.st_isempty(g) or not extensions.st_isvalid(g) or extensions.st_ndims(g)<>2 or
 not extensions.st_coveredby(g,extensions.st_makeenvelope(-180,-90,180,90,4326)) then raise exception 'Invalid boundary'; end if;
 perform 1 from public.coverage_zones z where z.code=zone for update;
 if not found or expected is distinct from coalesce((select rev from private.zone_plans where code=zone),0)
 then raise exception 'Reload zone'; end if;
 insert into private.zone_plans(code,shape,updated_by) values(zone,coords,auth.uid())
 on conflict(code) do update set shape=excluded.shape,rev=private.zone_plans.rev+1,updated_at=now(),updated_by=auth.uid();
end $$;

create function public.assign_clinical_zones(person uuid,codes text[],previous text[]) returns void
language plpgsql security definer set search_path='' as $$
declare current_codes text[];
begin
 perform private.require_portal_verification();
 if private.is_founder() is not true then raise insufficient_privilege; end if;
 perform 1 from public.profiles where id=person and role in ('admin','doctor') for update;
 if not found or codes is null or previous is null then raise exception 'Invalid clinician'; end if;
 current_codes:=array(select code from private.clinician_zones where clinician=person);
 if not (current_codes @> previous and previous @> current_codes) then raise exception 'Reload zones'; end if;
 delete from private.clinician_zones where clinician=person;
 insert into private.clinician_zones select person,unnest(codes);
end $$;
revoke all on function public.zone_planning(),public.edit_zone_plan(text,jsonb,bigint),public.assign_clinical_zones(uuid,text[],text[]) from public,anon;
grant execute on function public.zone_planning(),public.edit_zone_plan(text,jsonb,bigint),public.assign_clinical_zones(uuid,text[],text[]) to authenticated;
