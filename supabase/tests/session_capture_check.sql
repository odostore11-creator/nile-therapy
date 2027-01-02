do $$
declare tech uuid:=gen_random_uuid(); d uuid; f uuid; pid bigint; entry jsonb; sid bigint; k text; visit bigint;
begin
 select id into strict d from public.profiles where username='dr.mona';
 select id into strict f from public.profiles where username='founder2';
 insert into auth.users(id) values(tech);
 insert into public.profiles(id,username,role,full_name) values(tech,'capture_test','tech','Demo');
 insert into public.patients(full_name,created_by) values('Capture Patient',d) returning id into pid;
 insert into public.appointments(doctor_id,patient_name,patient_id,appt_date,session_type,location_url)
 values(d,'Capture Patient',pid,current_date,'Clinic','https://old.invalid') returning id into visit;
 entry:=jsonb_build_object('doctor_id',d,'patient_name','Capture Patient','patient_id',pid,'location','Demo','notes','','session_type','Clinic','client_ref',gen_random_uuid(),'session_date',current_date,'location_url','https://old.invalid');
 perform set_config('request.jwt.claims',json_build_object('sub',d,'role','authenticated')::text,true);
 perform set_config('request.path','/rpc/log_session_visit',true);
 set local role authenticated;
 if public.session_upload_rule() then raise exception 'default'; end if;
 begin perform public.session_upload_rule(true,false);raise exception 'non tech';exception when insufficient_privilege then null;end;
 begin perform public.log_session_visit(entry,visit);raise exception 'stale address';exception when others then if sqlerrm<>'SESSION_GPS_REQUIRED' then raise;end if;end;
 entry:=entry||jsonb_build_object('location_url','https://www.google.com/maps?q=30.012345,31.012345');
 begin insert into public.sessions(doctor_id,patient_id,patient_name,session_type,session_date,location,location_url)
 values(d,pid,'Capture Patient','Clinic',current_date,'Demo','https://old.invalid');raise exception 'direct write';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claims',json_build_object('sub',tech,'role','authenticated')::text,true);
 if not public.session_upload_rule(true,false) then raise exception 'toggle'; end if;
 perform set_config('request.jwt.claims',json_build_object('sub',d,'role','authenticated')::text,true);
 begin perform public.log_session_visit(entry,visit);raise exception 'missing';exception when others then if sqlerrm<>'SESSION_FILE_REQUIRED' then raise;end if;end;
 k:=d::text||'/'||gen_random_uuid()::text||'.png';
 begin perform public.log_session_visit(entry,visit,k);raise exception 'invalid';exception when others then if sqlerrm<>'SESSION_FILE_INVALID' then raise;end if;end;
 insert into storage.objects(bucket_id,name,owner_id) values('session-files',k,d::text);
 sid:=(public.log_session_visit(entry,visit,k)->>'id')::bigint;
 if not exists(select from storage.objects where name=k) then raise exception 'missing attachment';end if;
 perform set_config('request.jwt.claims',json_build_object('sub',tech,'role','authenticated')::text,true);
 if exists(select from storage.objects where name=k) then raise exception 'tech read';end if;
 perform public.session_upload_rule(false,true);
 perform set_config('request.jwt.claims',json_build_object('sub',f,'role','authenticated')::text,true);
 if not exists(select from storage.objects where name=k) then raise exception 'founder read';end if;
 delete from public.sessions where id=sid;
 if exists(select from storage.objects where name=k) then raise exception 'deleted access'; end if;
 perform set_config('request.path','/rpc/restore_portal_record',true);
 perform public.restore_portal_record((select id from public.change_log where action='delete' and table_name='sessions' and row_id=sid::text));
 if not exists(select from storage.objects where name=k) then raise exception 'restore file'; end if;
 perform set_config('request.path','/rpc/log_session_visit',true);
 perform public.log_session_visit(entry,null,null,200,10);
 perform set_config('request.jwt.claims',json_build_object('sub',d,'role','authenticated')::text,true);
 entry:=entry||jsonb_build_object('client_ref',gen_random_uuid(),'session_type','Online','location_url','');
 sid:=(public.log_session_visit(entry)->>'id')::bigint;
 if (public.log_session_visit(entry)->>'id')::bigint<>sid then raise exception 'retry';end if;
 reset role;
end $$;
