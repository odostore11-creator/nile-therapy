do $$
declare f uuid; d uuid; pid bigint; a jsonb; b jsonb; r jsonb;
begin
 select id into strict f from public.profiles where username='founder2';
 select id into strict d from public.profiles where username='dr.mona';
 insert into public.patients(full_name,created_by) values('Test Patient',d) returning id into pid;
 if not exists(select from storage.buckets where id='patient-documents' and not public and
   'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'=any(allowed_mime_types)) then raise exception 'Bucket'; end if;
 insert into public.patient_documents(id,patient_id,title,mime,bytes,uploaded_by)
   values(gen_random_uuid(),pid,'Test','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',123,d);
 a:=jsonb_build_object('doctor_id',d,'doctor_name','dr.mona','patient_id',pid,'patient_name','Test Patient',
   'location','Clinic','session_date',current_date-1,'session_time','12:20','duration_min',45,
   'session_type','Clinic','price',150,'commission',0,'client_ref',gen_random_uuid(),'notes','');
 b:=a||jsonb_build_object('doctor_id',f,'doctor_name','founder2','client_ref',gen_random_uuid());
 perform set_config('request.jwt.claims',json_build_object('sub',d,'role','authenticated')::text,true);
 set local role authenticated;
 begin perform public.import_sessions(jsonb_build_array(a),true); raise exception 'Doctor import'; exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claims',json_build_object('sub',f,'role','authenticated')::text,true);
 r:=public.import_sessions(jsonb_build_array(a,b));
 if r->>'saved'<>'0' or exists(select from public.sessions where patient_id=pid) then raise exception 'Dry run'; end if;
 begin perform public.import_sessions(jsonb_build_array(a,b||jsonb_build_object('notes',repeat('x',2500))),true);
   raise exception 'Bad row'; exception when check_violation then null; end;
 if exists(select from public.sessions where patient_id=pid) then raise exception 'Partial write'; end if;
 r:=public.import_sessions(jsonb_build_array(a,a),true);
 if r->>'duplicates'<>'[2]' then raise exception 'Same batch'; end if;
 r:=public.import_sessions(jsonb_build_array(a,b),true);
 if r->>'saved'<>'2' or (select count(*) from public.session_fees sf join public.sessions s on s.id=sf.session_id
 where s.patient_id=pid and sf.price=150 and sf.commission=0)<>2 then raise exception 'Save'; end if;
 r:=public.import_sessions(jsonb_build_array(a||jsonb_build_object('client_ref',gen_random_uuid())),true);
 if r->>'duplicates'<>'[1]' then raise exception 'Duplicate'; end if;
 reset role;
end $$;
