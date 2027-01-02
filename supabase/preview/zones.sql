-- Local compatibility fixture for the hosted zone columns and booking behavior.
create table public.coverage_zones(code text primary key,shape jsonb,sort integer);
alter table public.appointments add column zone_code text references public.coverage_zones(code);
alter table public.patient_requests add column zone_code text references public.coverage_zones(code);
CREATE OR REPLACE FUNCTION private.book_request(r patient_requests, doc uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare appt bigint;
begin
  insert into public.appointments (doctor_id, patient_id, patient_name, location, location_url, session_type, appt_date, appt_time, duration_min, notes)
  values (doc, r.patient_id, r.patient_name,
          left(coalesce(nullif(concat_ws(', ', nullif(r.address, ''), nullif(r.governorate, '')), ''),
                        'Map pin ' || round(r.lat::numeric, 5) || ', ' || round(r.lng::numeric, 5), ''), 200),
          case when r.lat is null then '' else 'https://www.google.com/maps?q=' || round(r.lat::numeric, 6) || ',' || round(r.lng::numeric, 6) end,
          r.session_type, r.preferred_date, r.preferred_time, r.duration_min,
          left(trim(both ' ·' from concat_ws(' · ', nullif(r.notes, ''), case when r.phone <> '' then 'Tel: ' || r.phone end,
               case when r.preferred_slot not in ('', 'any') then 'Time: ' || r.preferred_slot end,
               case when r.service <> '' then 'Service: ' || r.service end)), 2000))
  returning id into appt;
  return appt;
end $function$
;
