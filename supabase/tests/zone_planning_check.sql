do $$
declare f uuid;d uuid;s jsonb:='[[[[31,30],[32,30],[32,31],[31,30]]]]';
begin
 select id into strict f from public.profiles where username='founder2';
 select id into strict d from public.profiles where username='dr.mona';
 insert into public.coverage_zones(code,sort) values('QA1',1),('QA2',2);
 perform set_config('request.jwt.claims',json_build_object('sub',d,'role','authenticated')::text,true);
 set local role authenticated;
 begin perform public.zone_planning();raise exception 'doctor access';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claims',json_build_object('sub',f,'role','authenticated')::text,true);
 perform public.edit_zone_plan('QA1',s,0);
 begin perform public.edit_zone_plan('QA1',s,0);raise exception 'stale';exception when others then if sqlerrm<>'Reload zone' then raise;end if;end;
 begin perform public.edit_zone_plan('QA1','[[[[31,30],[32,31],[31,31],[32,30],[31,30]]]]',1);raise exception 'crossed';exception when others then if sqlerrm<>'Invalid boundary' then raise;end if;end;
 perform public.assign_clinical_zones(d,array['QA1','QA2'],'{}');
 if jsonb_array_length(public.zone_planning()->0->'team')<>1 then raise exception 'assignment'; end if;
 perform public.assign_clinical_zones(d,'{}',array['QA1','QA2']);
 reset role;
 if exists(select from public.coverage_zones where code='QA1' and shape is not null) then raise exception 'routing changed'; end if;
end $$;
