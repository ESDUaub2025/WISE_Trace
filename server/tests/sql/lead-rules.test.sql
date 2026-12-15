begin;
set local search_path=public,extensions;
select no_plan();
-- A procedure version with the project lead's switches turned on (decisions D1-D5).
create temporary table lead(name text primary key,id uuid);
insert into lead values('cfg',gen_random_uuid()),('whey_src',gen_random_uuid()),('pm',gen_random_uuid()),
 ('b1',gen_random_uuid()),('b2',gen_random_uuid()),('b3',gen_random_uuid()),('b4',gen_random_uuid()),('b5',gen_random_uuid()),
 ('whey_ok',gen_random_uuid()),('whey_bad',gen_random_uuid()),('whey_old',gen_random_uuid()),
 ('pack4a',gen_random_uuid()),('pack4b',gen_random_uuid()),('pack5',gen_random_uuid());
grant select on lead to authenticated;
create function pg_temp.lid(lead_name text) returns uuid language sql stable as $$ select id from lead where name=lead_name $$;
create function pg_temp.sync(event_id uuid,action_name text,payload jsonb,seconds integer,config uuid default null) returns jsonb language sql as $$
 select public.apply_sync(jsonb_build_object('id',event_id,'author_id','20000000-0000-4000-8000-000000000001','cooperative_id','10000000-0000-4000-8000-000000000001','device_id','30000000-0000-4000-8000-000000000001','config_version_id',coalesce(config,pg_temp.lid('cfg')),'action',action_name,'observed_at',now()+make_interval(secs=>seconds),'payload',payload));
$$;
grant execute on function pg_temp.lid(text),pg_temp.sync(uuid,text,jsonb,integer,uuid) to authenticated;

insert into public.config_version(id,cooperative_id,kind,version,effective_at,status,definition)
select pg_temp.lid('cfg'),'10000000-0000-4000-8000-000000000001','sop',9999998,now()-interval '1 day','approved',c.definition||'{"blocking_checks":"critical","require_whey":true,"auto_accept_whey":true,"worker_problem_fix":true,"auto_release":true,"jars_out":true}'
from public.config_version c where c.id='40000000-0000-4000-8000-000000000001';
insert into public.lot(id,cooperative_id,type,code,state,unit,initial_quantity,supplier_id,producer_id,device_id,config_version_id,observed_at,generation_at)
select id,'10000000-0000-4000-8000-000000000001','whey','LEAD-W-'||id,'accepted','kg',100,'50000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',pg_temp.lid('cfg'),now()-interval '2 hours',now()-interval '3 hours' from lead where name='whey_src';
insert into public.lot(id,cooperative_id,type,code,state,unit,initial_quantity,producer_id,device_id,config_version_id,observed_at)
select id,'10000000-0000-4000-8000-000000000001','packaging_material','LEAD-PM-'||id,'received','unit',100,'20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',pg_temp.lid('cfg'),now()-interval '2 hours' from lead where name='pm';
insert into public.inventory_movement select gen_random_uuid(),'10000000-0000-4000-8000-000000000001',id,'produced',100,case when name='pm' then 'unit' else 'kg' end,'receipt','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',now()-interval '2 hours',now() from lead where name in ('whey_src','pm');
insert into public.lot(id,cooperative_id,type,code,state,stage,unit,initial_quantity,producer_id,device_id,config_version_id,observed_at)
select id,'10000000-0000-4000-8000-000000000001','batch','LEAD-'||name||'-'||id,case when name in ('b1','b3') then 'draft' else 'in_production' end,case when name in ('b1','b3') then 'preparation' when name='b2' then 'drying' else 'packing' end,'kg',0,'20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',pg_temp.lid('cfg'),now()-interval '1 hour' from lead where name in ('b1','b2','b3','b4','b5');
insert into public.consumption select gen_random_uuid(),'10000000-0000-4000-8000-000000000001',pg_temp.lid('whey_src'),id,10,'kg','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',now()-interval '50 minutes',now(),'mixing' from lead where name in ('b1','b4','b5');
insert into public.operational_record(id,cooperative_id,lot_id,kind,definition_key,config_version_id,payload,author_id,device_id,observed_at)
select gen_random_uuid(),'10000000-0000-4000-8000-000000000001',id,'checkpoint','hygiene',pg_temp.lid('cfg'),'{"all_ok":true}','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',now()-interval '40 minutes' from lead where name in ('b4','b5');
-- Batch 5 had a drying reading out of range, still open when it reaches packing.
insert into public.operational_record(id,cooperative_id,lot_id,kind,definition_key,config_version_id,payload,author_id,device_id,observed_at)
values(gen_random_uuid(),'10000000-0000-4000-8000-000000000001',pg_temp.lid('b5'),'checkpoint','drying_temperature',pg_temp.lid('cfg'),'{"value":60,"unit":"°C"}','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',now()-interval '30 minutes');
insert into public.deviation(id,cooperative_id,lot_id,category,severity,issue,detected_value,author_id,device_id,observed_at)
values(gen_random_uuid(),'10000000-0000-4000-8000-000000000001',pg_temp.lid('b5'),'drying_temperature','major','Out-of-range measurement','{"value":60}','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',now()-interval '30 minutes');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"20000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}',true);

-- D2: whey that meets every spec is accepted on receipt; anything else waits for a person.
select is(pg_temp.sync(pg_temp.lid('whey_ok'),'receipt',jsonb_build_object('type','whey','supplier_id','50000000-0000-4000-8000-000000000001','quantity',40,'unit','kg','generation_at',now()-interval '2 hours','facts',jsonb_build_object('ph',5,'reception_temperature',4)),0)->>'status','synced','Whey within spec synchronizes');
select is((select state from public.lot where id=pg_temp.lid('whey_ok')),'accepted','Whey within every spec is accepted automatically');
select ok((select automatic and signoff_id is null from public.decision where lot_id=pg_temp.lid('whey_ok')),'Automatic acceptance is recorded as automatic, not as a PIN sign-off');
select is((select expires_at from public.lot where id=pg_temp.lid('whey_ok')),(select generation_at+interval '48 hours' from public.lot where id=pg_temp.lid('whey_ok')),'Accepted whey expires at the procedure''s maximum age');
select pg_temp.sync(pg_temp.lid('whey_bad'),'receipt',jsonb_build_object('type','whey','supplier_id','50000000-0000-4000-8000-000000000001','quantity',40,'unit','kg','generation_at',now()-interval '2 hours','facts',jsonb_build_object('ph',7.5,'reception_temperature',4)),0);
select is((select state from public.lot where id=pg_temp.lid('whey_bad')),'received','Whey outside a spec waits for a decision');
select pg_temp.sync(pg_temp.lid('whey_old'),'receipt',jsonb_build_object('type','whey','supplier_id','50000000-0000-4000-8000-000000000001','quantity',40,'unit','kg','generation_at',now()-interval '49 hours','facts',jsonb_build_object('ph',5,'reception_temperature',4)),0);
select is((select state from public.lot where id=pg_temp.lid('whey_old')),'received','Whey past its maximum age is not accepted automatically');
select is((select count(*)::integer from public.decision where lot_id in (pg_temp.lid('whey_bad'),pg_temp.lid('whey_old'))),0,'No automatic decision for whey that needs a person');

-- D3: only a critical check stops the next stage.
select is(pg_temp.sync(gen_random_uuid(),'stage',jsonb_build_object('lot_id',pg_temp.lid('b1'),'next_stage','mixing'),1)->>'error','Critical stage check missing or not fixed','A critical check never recorded stops the next stage');
select is(pg_temp.sync(gen_random_uuid(),'stage',jsonb_build_object('lot_id',pg_temp.lid('b2'),'next_stage','grinding'),1)->>'status','synced','A missing non-critical check does not stop production');

-- D4: a failed critical check holds the batch until the worker rechecks and records the fix.
select is(pg_temp.sync(gen_random_uuid(),'checkpoint',jsonb_build_object('lot_id',pg_temp.lid('b1'),'definition_key','hygiene','values',jsonb_build_object('all_ok',false)),2)->>'status','synced','A failed critical check is recorded');
select is((select state from public.lot where id=pg_temp.lid('b1')),'on_hold','A failed critical check holds the batch');
select is(pg_temp.sync(gen_random_uuid(),'problem_fix',jsonb_build_object('lot_id',pg_temp.lid('b1'),'definition_key','hygiene','corrective_action','Re-cleaned the tools'),3)->>'error','Recheck and pass the check before closing the problem','A problem cannot be closed before a passing recheck');
select is(pg_temp.sync(gen_random_uuid(),'checkpoint',jsonb_build_object('lot_id',pg_temp.lid('b1'),'definition_key','hygiene','values',jsonb_build_object('all_ok',true)),4)->>'status','synced','The worker rechecks while the batch is held');
select is(pg_temp.sync(gen_random_uuid(),'problem_fix',jsonb_build_object('lot_id',pg_temp.lid('b1'),'definition_key','hygiene','corrective_action','x'),5)->>'error','Say what was done to fix the problem','The fix must say what was done');
select is(pg_temp.sync(gen_random_uuid(),'problem_fix',jsonb_build_object('lot_id',pg_temp.lid('b1'),'definition_key','hygiene','corrective_action','Re-cleaned and sanitised the tools'),5)->>'status','synced','After a passing recheck the worker closes the problem');
select is((select corrective_action||' / '||(closed_at is not null)::text||' / '||(reviewer_id='20000000-0000-4000-8000-000000000001')::text from public.deviation where lot_id=pg_temp.lid('b1') and category='hygiene'),'Re-cleaned and sanitised the tools / true / true','The problem keeps the worker''s fix and who closed it');
select is((select state from public.lot where id=pg_temp.lid('b1')),'draft','The batch goes back to where it was once the critical problem is fixed');
select is(pg_temp.sync(gen_random_uuid(),'problem_fix',jsonb_build_object('lot_id',pg_temp.lid('b1'),'definition_key','hygiene','corrective_action','Cleaned again'),5)->>'error','No open problem for this check','A check without an open problem has nothing to close');
select is(pg_temp.sync(gen_random_uuid(),'stage',jsonb_build_object('lot_id',pg_temp.lid('b1'),'next_stage','mixing'),6)->>'status','synced','The batch moves on after the fix');
select is(pg_temp.sync(gen_random_uuid(),'checkpoint',jsonb_build_object('lot_id',pg_temp.lid('b1'),'definition_key','hygiene','values',jsonb_build_object('all_ok',true)),7)->>'error','Checkpoint stage mismatch','An earlier stage''s check is not recorded again without an open problem');

-- D1: no batch goes on without a recorded whey delivery.
select pg_temp.sync(gen_random_uuid(),'checkpoint',jsonb_build_object('lot_id',pg_temp.lid('b3'),'definition_key','hygiene','values',jsonb_build_object('all_ok',true)),1);
select is(pg_temp.sync(gen_random_uuid(),'stage',jsonb_build_object('lot_id',pg_temp.lid('b3'),'next_stage','mixing'),2)->>'error','Add the whey delivery before the next stage','A batch without whey cannot leave its first stage');

-- D4: jars from a batch with no open problems enter stock when packed, and more can be packed later.
select is(pg_temp.sync(pg_temp.lid('pack4a'),'packaging',jsonb_build_object('batch_id',pg_temp.lid('b4'),'package_count',4,'size_kg',1,'best_before',current_date+100,'packaging_material_id',pg_temp.lid('pm'),'package_type','kraft','storage_location','Shelf A'),10)->>'status','synced','Packing a batch without problems synchronizes');
select is((select state from public.lot where id=pg_temp.lid('pack4a')),'released','Jars from a batch without open problems enter stock');
select is((select state from public.lot where id=pg_temp.lid('b4')),'released','The batch is released with its jars');
select ok((select automatic and signoff_id is null and outcome='released' from public.decision where lot_id=pg_temp.lid('b4')),'Automatic release is recorded as automatic');
select is(pg_temp.sync(pg_temp.lid('pack4b'),'packaging',jsonb_build_object('batch_id',pg_temp.lid('b4'),'package_count',2,'size_kg',1,'best_before',current_date+100,'packaging_material_id',pg_temp.lid('pm'),'package_type','kraft','storage_location','Shelf A'),11)->>'status','synced','More jars can be packed from a released batch');
select is((select state from public.lot where id=pg_temp.lid('pack4b')),'released','Later jars enter stock too');

-- D5: jars out of stock.
select is(pg_temp.sync(gen_random_uuid(),'movement',jsonb_build_object('lot_id',pg_temp.lid('pack4a'),'type','sold','quantity',-3,'unit','unit','reason','market'),12)->>'status','synced','Released jars can be sold');
select is((select type||' / '||reason from public.inventory_movement where lot_id=pg_temp.lid('pack4a') and quantity=-3),'sold / jars sold: market','A sale is kept as sold with the worker''s note');
select is(pg_temp.sync(gen_random_uuid(),'movement',jsonb_build_object('lot_id',pg_temp.lid('pack4a'),'type','given','quantity',-1,'unit','unit'),12)->>'status','synced','Released jars can be given away');
select is((select type||' / '||reason from public.inventory_movement where lot_id=pg_temp.lid('pack4a') and quantity=-1),'distributed / jars given','Given jars count as distributed');
select is(public.lot_available(pg_temp.lid('pack4a')),0::numeric,'Stock goes down by the jars out');
select is(pg_temp.sync(gen_random_uuid(),'movement',jsonb_build_object('lot_id',pg_temp.lid('pack4a'),'type','used','quantity',-1,'unit','unit'),12)->>'error','Movement exceeds stock','Jars out cannot exceed stock');
select is(pg_temp.sync(gen_random_uuid(),'movement',jsonb_build_object('lot_id',pg_temp.lid('pack4b'),'type','sold','quantity',-1,'unit','unit','reason','market'),12,'40000000-0000-4000-8000-000000000001')->>'error','Unsupported manual movement','Jars out need the procedure switch');

-- D4: jars from a batch with an open problem wait, and enter stock once the worker fixes it.
select is(pg_temp.sync(pg_temp.lid('pack5'),'packaging',jsonb_build_object('batch_id',pg_temp.lid('b5'),'package_count',4,'size_kg',1,'best_before',current_date+100,'packaging_material_id',pg_temp.lid('pm'),'package_type','kraft','storage_location','Shelf A'),13)->>'status','synced','Packing a batch with an open problem synchronizes');
select is((select state from public.lot where id=pg_temp.lid('pack5')),'awaiting_review','Jars from a batch with an open problem wait');
select is(pg_temp.sync(gen_random_uuid(),'movement',jsonb_build_object('lot_id',pg_temp.lid('pack5'),'type','used','quantity',-1,'unit','unit'),14)->>'error','Only released unexpired stock can leave','Waiting jars cannot be used');
select is(pg_temp.sync(gen_random_uuid(),'movement',jsonb_build_object('lot_id',pg_temp.lid('pack5'),'type','damaged','quantity',-1,'unit','unit'),15)->>'status','synced','Damaged jars can always be recorded');
select is((select type from public.inventory_movement where lot_id=pg_temp.lid('pack5') and quantity=-1),'disposed','Damaged jars count as disposed');
select is(pg_temp.sync(gen_random_uuid(),'checkpoint',jsonb_build_object('lot_id',pg_temp.lid('b5'),'definition_key','drying_temperature','values',jsonb_build_object('value',30,'unit','°C')),16)->>'status','synced','An earlier stage''s check can be rechecked while its problem is open');
select is(pg_temp.sync(gen_random_uuid(),'problem_fix',jsonb_build_object('lot_id',pg_temp.lid('b5'),'definition_key','drying_temperature','corrective_action','Moved the trays to the shaded rack'),17)->>'status','synced','The worker closes the drying problem');
select is((select state from public.lot where id=pg_temp.lid('pack5')),'released','Waiting jars enter stock once the problem is fixed');
select is((select state from public.lot where id=pg_temp.lid('b5')),'released','The batch is released once the problem is fixed');

-- Without the switches the earlier rules hold.
select is(pg_temp.sync(gen_random_uuid(),'problem_fix',jsonb_build_object('lot_id','60000000-0000-4000-8000-000000000002','definition_key','drying_temperature','corrective_action','Moved the trays'),18,'40000000-0000-4000-8000-000000000001')->>'error','This procedure needs a reviewer to close problems','Workers close problems only when the procedure allows it');
reset role;
select throws_ok($$insert into public.decision(id,cooperative_id,lot_id,outcome,reason,user_id,observed_at) values(gen_random_uuid(),'10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','rejected','No sign-off','20000000-0000-4000-8000-000000000002',now())$$,'23514',null,'A person''s decision still needs a sign-off');
select * from finish();
rollback;
