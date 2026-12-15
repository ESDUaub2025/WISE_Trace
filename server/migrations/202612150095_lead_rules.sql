-- The project lead's production rules (Dec 2026, decisions D1-D4), as switches in the approved procedure.
-- A procedure without these switches keeps the earlier behaviour unchanged.
--   blocking_checks: 'critical'   only a critical check stops the next stage or holds back the jars (D3)
--   require_whey: true            a batch cannot leave its first stage without a recorded whey delivery (D1)
--   auto_accept_whey: true        whey that meets every reception spec is accepted on receipt (D2)
--   worker_problem_fix: true      the worker rechecks and records the fix; the system closes the problem (D4)
--   auto_release: true            jars from a batch with no open problems enter stock when packed (D4)
--   jars_out: true                workers record jars sold, given, used or damaged from stock (D5)

-- Automatic decisions carry no PIN sign-off; they say so instead of borrowing one.
alter table public.decision add column automatic boolean not null default false;
alter table public.decision alter column signoff_id drop not null;
alter table public.decision add constraint decision_signed check(automatic or signoff_id is not null);

-- A check's severity, with the defaults the checkpoint triggers already use.
create function private.check_severity(c jsonb) returns text language sql immutable set search_path='' as $$
 select coalesce(c->>'severity',case when c->>'unit' is not null or c->>'response_type'='number' then 'major' else 'critical' end);
$$;
-- Whether a missing record of this check blocks release under the procedure.
create function private.blocks_release(c jsonb,rules jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce((c->>'required')::boolean,false) and (coalesce(rules->>'blocking_checks','required')<>'critical' or private.check_severity(c)='critical');
$$;
-- Whether the latest record of a check passed: the checklist was all OK and the reading in range.
create function private.latest_check_passed(target uuid,check_key text,def jsonb) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select coalesce(r.payload->>'all_ok','true')<>'false'
  and not coalesce((r.payload->>'value')::numeric<(def->>'min')::numeric,false)
  and not coalesce((r.payload->>'value')::numeric>(def->>'max')::numeric,false)
  from public.operational_record r where r.lot_id=target and r.definition_key=check_key order by r.observed_at desc,r.recorded_at desc limit 1),false);
$$;

create or replace function public.advance_stage(target uuid,next_stage text) returns void language plpgsql security definer set search_path='' as $$
declare l public.lot; rules jsonb; current_index integer; next_index integer; c jsonb;event_time timestamptz;
begin
 select * into l from public.lot where id=target for update;
 if not private.can_operate(l.cooperative_id,array['producer','supervisor']) then raise exception 'Producer permission required'; end if;
 if l.type<>'batch' or l.state not in ('draft','in_production') then raise exception 'Invalid stage transition'; end if;
 select definition into rules from public.config_version where id=l.config_version_id;
 select ordinality into current_index from jsonb_array_elements(rules->'stages') with ordinality where value->>'key'=l.stage;
 select ordinality into next_index from jsonb_array_elements(rules->'stages') with ordinality where value->>'key'=next_stage;
 if next_index is null or current_index is null or next_index<>current_index+1 then raise exception 'Stages must advance in order'; end if;
 if rules->>'blocking_checks'='critical' then
  -- D3: a critical check never passed, or failed and not yet fixed, stops the batch; other checks do not.
  for c in select value from jsonb_array_elements(rules->'checkpoints') where value->>'stage'=l.stage and private.check_severity(value)='critical' loop
   if not exists(select 1 from public.operational_record where lot_id=target and definition_key=c->>'key')
    or exists(select 1 from public.deviation where lot_id=target and category=c->>'key' and closed_at is null) then raise exception 'Critical stage check missing or not fixed'; end if;
  end loop;
 else
  for c in select value from jsonb_array_elements(rules->'checkpoints') where value->>'stage'=l.stage and (value->>'required')::boolean loop
   if not exists(select 1 from public.operational_record where lot_id=target and definition_key=c->>'key') then raise exception 'Stage checkpoint missing'; end if;
  end loop;
 end if;
 -- D1: no batch goes on without a recorded whey delivery.
 if coalesce((rules->>'require_whey')::boolean,false) and current_index=1 and not exists(select 1 from public.consumption u join public.lot w on w.id=u.input_lot_id where u.output_lot_id=target and w.type='whey') then raise exception 'Add the whey delivery before the next stage'; end if;
 -- Client stage envelopes carry the actual observation time unchanged.
 -- Legacy online RPCs generate a boundary after every observation already saved,
 -- even when a device clock is slightly ahead of the database clock.
 if current_setting('wise.sync_action',true) is distinct from 'stage' then
  select greatest(clock_timestamp(),coalesce((select max(observed_at)+interval '1 microsecond' from public.stage_event where lot_id=target),'-infinity'::timestamptz),coalesce((select max(observed_at)+interval '1 microsecond' from public.operational_record where lot_id=target),'-infinity'::timestamptz)) into event_time;
  perform set_config('wise.observed_at',event_time::text,true);
 end if;
 update public.lot set state='in_production',stage=next_stage where id=target;
end $$;

-- Release gates follow the same D3 rule when the procedure asks for it.
create or replace function public.transition_lot(target uuid,outcome text,reason text,sign uuid) returns void language plpgsql security definer set search_path='' as $$
declare l public.lot; rules jsonb; required jsonb; missing integer; m public.membership;
begin
 if length(trim(reason))<3 then raise exception 'Decision reason required'; end if;
 select * into l from public.lot where id=target for update;
 select * into m from public.membership where user_id=wise_auth.uid();
 select definition into rules from public.config_version where id=l.config_version_id;
 if l.type='whey' then
 if not(private.can_operate(l.cooperative_id,array['supervisor','food_safety']) or (private.can_operate(l.cooperative_id,array['producer']) and coalesce((m.authorizations->>'receive_whey')::boolean,false))) then raise exception 'Whey decision permission required'; end if;
 if outcome not in ('accepted','hold','rejected') or l.state not in ('received','hold','on_hold','accepted') then raise exception 'Invalid whey transition'; end if;
 elsif l.type='batch' then
 if not private.can_operate(l.cooperative_id,array['supervisor','food_safety']) then raise exception 'Release permission required'; end if;
 if outcome not in ('released','on_hold','rejected') or l.state not in ('awaiting_review','on_hold') then raise exception 'Invalid batch transition'; end if;
 else raise exception 'Unsupported decision'; end if;
 perform private.consume_signoff(sign,'decision',target);
 if outcome='released' then
 if exists(select 1 from public.deviation where lot_id=target and severity='critical' and closed_at is null) then raise exception 'Open critical deviation blocks release'; end if;
 if l.producer_id=wise_auth.uid() and not coalesce((rules->>'self_release')::boolean,false) then raise exception 'Separation of duties blocks release'; end if;
 if coalesce((rules->>'lab_before_release')::boolean,false) and not exists(select 1 from public.operational_record where lot_id=target and kind='lab' and payload->>'result'='pass') then raise exception 'Required lab result missing'; end if;
 select count(*) into missing from jsonb_array_elements(coalesce(rules->'checkpoints','[]')) c where private.blocks_release(c,rules) and not exists(select 1 from public.operational_record r where r.lot_id=target and r.definition_key=c->>'key');
 if missing>0 then raise exception 'Required records missing'; end if;
 if not exists(select 1 from public.packaging_detail where batch_id=target) then raise exception 'Packaging information missing'; end if;
 end if;
 perform set_config('wise.transition','authorized',true); perform set_config('wise.reason',reason,true);
 update public.lot set state=outcome,wise_review=(outcome='released' and producer_id=wise_auth.uid()),expires_at=case when type='whey' and outcome='accepted' then generation_at+make_interval(hours => (rules->>'whey_max_age_hours')::integer) else expires_at end where id=target;
 if l.type='batch' then update public.lot set state=outcome where id in (select lot_id from public.packaging_detail where batch_id=target); end if;
 insert into public.decision values(gen_random_uuid(),l.cooperative_id,target,outcome,reason,wise_auth.uid(),sign,now(),now());
end $$;

create or replace function private.check_release_evidence() returns trigger language plpgsql security definer set search_path='' as $$
declare rules jsonb; checkpoint jsonb;
begin
 if NEW.outcome<>'released' then return NEW; end if;
 select cv.definition into rules from public.lot l join public.config_version cv on cv.id=l.config_version_id where l.id=NEW.lot_id;
 for checkpoint in select value from jsonb_array_elements(rules->'checkpoints') where coalesce((value->>'required_photo')::boolean,false) and private.blocks_release(value,rules) loop
 if not exists(select 1 from public.operational_record record join public.attachment evidence on evidence.record_id=record.id where record.lot_id=NEW.lot_id and record.definition_key=checkpoint->>'key' and evidence.media_type like 'image/%') then raise exception 'Required checkpoint photo has not synchronized'; end if;
 end loop;return NEW;
end $$;

create or replace function private.require_checkpoint_intervals() returns trigger language plpgsql security definer set search_path='' as $$
declare cp jsonb;rules jsonb;started timestamptz;ended timestamptz;first_due timestamptz;seconds numeric;slots integer;
begin
 if NEW.outcome<>'released' then return NEW;end if;
 select cv.definition into rules from public.lot l join public.config_version cv on cv.id=l.config_version_id where l.id=NEW.lot_id;
 for cp in select value from jsonb_array_elements(rules->'checkpoints') where private.blocks_release(value,rules) and (value->>'interval_hours')::numeric>0 loop
  select min(observed_at) into started from public.stage_event where lot_id=NEW.lot_id and stage=cp->>'stage';
  if started is null then raise exception 'Required recurring stage history missing';end if;
  select least(NEW.observed_at,coalesce((select min(observed_at) from public.stage_event where lot_id=NEW.lot_id and stage<>cp->>'stage' and observed_at>started),NEW.observed_at)) into ended;
  first_due:=started+make_interval(secs=>coalesce((cp->>'offset_hours')::numeric,0)*3600);seconds:=(cp->>'interval_hours')::numeric*3600;
  slots:=greatest(0,ceil(extract(epoch from ended-first_due)/seconds)::integer);
  if slots>100000 then raise exception 'Recurring checkpoint history exceeds review limit';end if;
  if slots>0 then for slot in 0..slots-1 loop
   if not exists(select 1 from public.operational_record r where r.lot_id=NEW.lot_id and r.definition_key=cp->>'key' and r.observed_at>=started and r.observed_at<ended and greatest(0,floor(extract(epoch from r.observed_at-first_due)/seconds))=slot and (not coalesce((cp->>'required_photo')::boolean,false) or exists(select 1 from public.attachment a where a.record_id=r.id and a.media_type like 'image/%'))) then raise exception 'Required recurring checkpoint interval missing';end if;
  end loop;end if;
 end loop;
 return NEW;
end $$;

-- D2: whey that meets every reception spec is accepted on receipt. Anything else waits for a person.
create function private.auto_accept_whey(target uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare w public.lot; rules jsonb; spec jsonb; reading numeric; max_age integer;
begin
 select * into w from public.lot where id=target for update;
 select definition into rules from public.config_version where id=w.config_version_id;
 if w.type<>'whey' or w.state<>'received' or not coalesce((rules->>'auto_accept_whey')::boolean,false) then return false; end if;
 max_age:=(rules->>'whey_max_age_hours')::integer;
 if w.generation_at is null or max_age is null or w.generation_at+make_interval(hours=>max_age)<=greatest(w.observed_at,now()) then return false; end if;
 for spec in select value from jsonb_array_elements(coalesce(rules->'reception_measurements','[]')) loop
  if spec->>'response_type'='text' then continue; end if;
  reading:=(w.facts->>(spec->>'key'))::numeric;
  if reading is null then if coalesce((spec->>'required')::boolean,false) then return false; end if; continue; end if;
  if reading<(spec->>'min')::numeric or reading>(spec->>'max')::numeric then return false; end if;
 end loop;
 if w.facts->>'appearance'='abnormal' or w.facts->>'odour'='abnormal' or w.facts->>'container_condition'='damaged' then return false; end if;
 if w.facts->'declarations' ? 'pasteurized' and w.facts->'declarations'->'pasteurized' is distinct from 'true'::jsonb then return false; end if;
 begin
  perform set_config('wise.reason','Accepted automatically: every reception spec met',true);
  insert into public.decision(id,cooperative_id,lot_id,outcome,reason,user_id,signoff_id,observed_at,automatic) values(gen_random_uuid(),w.cooperative_id,w.id,'accepted','Accepted automatically: every reception spec met',wise_auth.uid(),null,w.observed_at,true);
  update public.lot set state='accepted',expires_at=generation_at+make_interval(hours=>max_age) where id=target;
  return true;
 exception when others then
  -- Another reception rule refused it: the delivery stays received for a person to decide.
  return false;
 end;
end $$;

-- What still keeps a batch's jars out of stock, or null when nothing does.
create function private.release_blocker(b public.lot,rules jsonb) returns text language plpgsql stable security definer set search_path='' as $$
begin
 if exists(select 1 from public.deviation d where d.closed_at is null and (d.lot_id=b.id or d.lot_id in (select lot_id from public.packaging_detail where batch_id=b.id))) then return 'Open problem on the batch'; end if;
 if exists(select 1 from jsonb_array_elements(coalesce(rules->'checkpoints','[]')) c where private.blocks_release(c,rules) and not exists(select 1 from public.operational_record r where r.lot_id=b.id and r.definition_key=c->>'key')) then return 'Required records missing'; end if;
 if coalesce((rules->>'lab_before_release')::boolean,false) and not exists(select 1 from public.operational_record where lot_id=b.id and kind='lab' and payload->>'result'='pass') then return 'Required lab result missing'; end if;
 if not exists(select 1 from public.packaging_detail where batch_id=b.id) then return 'Packaging information missing'; end if;
 return null;
end $$;

-- D4: jars from a batch with no open problems enter stock without waiting for a reviewer.
-- Strict mode is for packing more from a batch already released: those jars must enter stock too.
create function private.auto_release(target uuid,strict boolean) returns boolean language plpgsql security definer set search_path='' as $$
declare b public.lot; rules jsonb; why text;
begin
 select * into b from public.lot where id=target for update;
 select definition into rules from public.config_version where id=b.config_version_id;
 if b.type is distinct from 'batch' or not coalesce((rules->>'auto_release')::boolean,false) then
  if strict then raise exception 'Batch already released'; end if;
  return false;
 end if;
 if b.state not in ('awaiting_review','released') then why:='Batch is not waiting for review'; else why:=private.release_blocker(b,rules); end if;
 if why is null then
  begin
   perform set_config('wise.transition','authorized',true);
   perform set_config('wise.reason','Released automatically: no open problems and every blocking check on record',true);
   if b.state<>'released' then
    insert into public.decision(id,cooperative_id,lot_id,outcome,reason,user_id,signoff_id,observed_at,automatic) values(gen_random_uuid(),b.cooperative_id,b.id,'released','Released automatically: no open problems and every blocking check on record',wise_auth.uid(),null,now(),true);
    update public.lot set state='released',wise_review=true where id=b.id;
   end if;
   update public.lot set state='released',wise_review=true where id in (select lot_id from public.packaging_detail where batch_id=b.id) and state='awaiting_review';
   perform set_config('wise.transition','',true);
  exception when others then get stacked diagnostics why=MESSAGE_TEXT;
  end;
 end if;
 if why is not null and strict then raise exception 'Jars cannot enter stock: %',why; end if;
 return why is null;
end $$;

-- After the last critical problem is fixed, a held lot and its held jars go back to where they were.
create function private.lift_hold(target uuid) returns void language plpgsql security definer set search_path='' as $$
declare held public.lot; previous text;
begin
 for held in select * from public.lot where state='on_hold' and (id=target or id in (select lot_id from public.packaging_detail where batch_id=target)) for update loop
  if exists(select 1 from public.deviation where severity='critical' and closed_at is null and (lot_id=held.id or lot_id=target)) then continue; end if;
  select state into previous from public.lot_state_event where lot_id=held.id and state not in ('on_hold','hold') order by id desc limit 1;
  perform set_config('wise.transition','authorized',true);
  update public.lot set state=coalesce(previous,case when held.type='batch' then 'in_production' else 'awaiting_review' end) where id=held.id;
  perform set_config('wise.transition','',true);
 end loop;
end $$;

-- D4: the worker records what was done; the system checks the recheck passed before closing the problem.
create function private.fix_problem(target uuid,check_key text,fix text) returns integer language plpgsql security definer set search_path='' as $$
declare l public.lot; rules jsonb; def jsonb; last_check timestamptz; closed integer;
begin
 select * into l from public.lot where id=target for update;
 if l.id is null then raise exception 'Lot unavailable'; end if;
 select definition into rules from public.config_version where id=l.config_version_id;
 if not coalesce((rules->>'worker_problem_fix')::boolean,false) then raise exception 'This procedure needs a reviewer to close problems'; end if;
 if length(trim(coalesce(fix,'')))<3 then raise exception 'Say what was done to fix the problem'; end if;
 select value into def from jsonb_array_elements(coalesce(rules->'checkpoints','[]')) where value->>'key'=check_key;
 if def is null then raise exception 'Unknown checkpoint'; end if;
 select max(observed_at) into last_check from public.operational_record where lot_id=target and definition_key=check_key;
 if not private.latest_check_passed(target,check_key,def) or exists(select 1 from public.deviation where lot_id=target and category=check_key and closed_at is null and observed_at>=last_check) then raise exception 'Recheck and pass the check before closing the problem'; end if;
 perform set_config('wise.reason','Fixed by the worker: '||trim(fix),true);
 update public.deviation set corrective_action=trim(fix),resolution='Rechecked and passed',closed_at=now(),reviewer_id=wise_auth.uid() where lot_id=target and category=check_key and closed_at is null;
 get diagnostics closed=row_count;
 if closed=0 then raise exception 'No open problem for this check'; end if;
 perform private.lift_hold(target);
 if exists(select 1 from public.packaging_detail p join public.lot j on j.id=p.lot_id where p.batch_id=target and j.state='awaiting_review') then perform private.auto_release(target,false); end if;
 return closed;
end $$;

revoke all on function private.check_severity(jsonb),private.blocks_release(jsonb,jsonb),private.latest_check_passed(uuid,text,jsonb),private.auto_accept_whey(uuid),private.release_blocker(public.lot,jsonb),private.auto_release(uuid,boolean),private.lift_hold(uuid),private.fix_problem(uuid,text,text) from public,anon,authenticated;

create or replace function public.apply_sync(envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare eid uuid := (envelope->>'id')::uuid; coop uuid := (envelope->>'cooperative_id')::uuid; dev uuid := (envelope->>'device_id')::uuid;
 observed timestamptz := (envelope->>'observed_at')::timestamptz; action_name text := envelope->>'action'; p jsonb := envelope->'payload';
 cfg uuid := (envelope->>'config_version_id')::uuid; rules jsonb; m public.membership; l public.lot; prior public.sync_receipt; err text; state_value text; code_value text; batch public.lot;
 q numeric; unit_value text; required_module record; item jsonb; definition jsonb; movement_type text; movement_reason text;
begin
 select * into prior from public.sync_receipt where id=eid;
 if prior.id is not null then
 if prior.author_id<>wise_auth.uid() or prior.device_id<>dev then raise exception 'Idempotency owner mismatch'; end if;
 return jsonb_build_object('id',eid,'status',prior.status,'error',prior.error); end if;
 select * into m from public.membership where user_id=wise_auth.uid();
 if m.user_id is null or (m.cooperative_id is distinct from coop and not(action_name='deviation' and private.has_role(array['food_safety']))) or envelope->>'author_id' is distinct from wise_auth.uid()::text then raise exception 'Author/cooperative mismatch'; end if;
 if not exists(select 1 from public.device where id=dev and (cooperative_id=coop or (action_name='deviation' and private.has_role(array['food_safety']) and cooperative_id=m.cooperative_id)) and revoked_at is null) then raise exception 'Device revoked or unregistered'; end if;
 perform pg_advisory_xact_lock(hashtextextended(eid::text,0));
 select * into prior from public.sync_receipt where id=eid;
 if prior.id is not null then return jsonb_build_object('id',eid,'status',prior.status,'error',prior.error); end if;
 perform set_config('wise.sync_action',action_name,true);
 perform set_config('wise.observed_at',observed::text,true); perform set_config('wise.device_id',dev::text,true); perform set_config('wise.reason',coalesce(p->>'reason',''),true);
 begin
 if m.status<>'active' then raise exception 'Disabled account evidence retained for review'; end if;
 if not private.can_operate(coop,case when action_name='deviation' then array['producer','supervisor','manager','food_safety'] else array['producer','supervisor','manager'] end) then raise exception 'Operational permission required'; end if;
 if observed>now()+interval '5 minutes' then raise exception 'Impossible future observation'; end if;
 select cv.definition into rules from public.config_version cv where cv.id=cfg and cv.kind='sop' and cv.status in ('approved','retired') and cv.effective_at<=observed and (cv.cooperative_id is null or cv.cooperative_id=coop);
 if rules is null then raise exception 'Invalid effective configuration'; end if;

 if action_name='whey_decision' then
 perform public.transition_lot((p->>'lot_id')::uuid,p->>'outcome',p->>'reason',private.verify_offline_whey(envelope));
 elsif action_name='abandon' then
 perform public.abandon_batch((p->>'lot_id')::uuid,p->>'reason');
 elsif action_name in ('receipt','batch') then
 if not private.can_operate(coop,array['producer','supervisor']) then raise exception 'Producer permission required'; end if;
 if action_name='batch' then
 for required_module in select tm.* from public.training_module tm where tm.required and tm.config_version_id=cfg and tm.effective_at<=observed and not exists(select 1 from public.training_module newer where newer.module_key=tm.module_key and newer.config_version_id=tm.config_version_id and newer.version>tm.version and newer.effective_at<=observed) loop
 if not exists(select 1 from public.training_completion tc where tc.user_id=wise_auth.uid() and tc.module_id=required_module.id and tc.completed_at<=observed and (tc.expires_at is null or tc.expires_at>observed)) and not exists(select 1 from public.training_exception te where te.user_id=wise_auth.uid() and te.expires_at>observed) then raise exception 'Training required before batch creation'; end if;
 end loop;
 state_value:='draft';
 else
 if p->>'type' not in ('whey','ingredient','packaging_material') then raise exception 'Invalid receipt type'; end if;
 if p->>'type'='whey' and not(private.has_role(array['supervisor']) or coalesce((m.authorizations->>'receive_whey')::boolean,false)) then raise exception 'Receiving authorization required'; end if;
 if not exists(select 1 from public.supplier where id=(p->>'supplier_id')::uuid and cooperative_id=coop and status<>'suspended') then raise exception 'Supplier suspended or unavailable'; end if;
 state_value:='received'; end if;
 code_value := case when action_name='batch' then 'KB' when p->>'type'='whey' then 'WL' when p->>'type'='packaging_material' then 'PM' else 'IL' end || '-' || (select code from public.cooperative where id=coop) || '-' || to_char(observed at time zone 'Asia/Beirut','YYMMDD') || '-' || lpad(nextval('public.lot_code_sequence')::text,3,'0');
 insert into public.lot(id,cooperative_id,type,code,state,unit,initial_quantity,supplier_id,producer_id,device_id,config_version_id,observed_at,generation_at,expires_at,stage,facts)
 values(eid,coop,case when action_name='batch' then 'batch' else p->>'type' end,code_value,state_value,coalesce(p->>'unit','kg'),coalesce((p->>'quantity')::numeric,0),(p->>'supplier_id')::uuid,wise_auth.uid(),dev,cfg,observed,(p->>'generation_at')::timestamptz,(p->>'expires_at')::timestamptz,case when action_name='batch' then rules->'stages'->0->>'key' else null end,coalesce(p->'facts','{}'));
 if action_name='receipt' then insert into public.inventory_movement values(gen_random_uuid(),coop,eid,'produced',(p->>'quantity')::numeric,p->>'unit','receipt',wise_auth.uid(),dev,observed,now()); end if;
 if action_name='receipt' and p->>'type'='whey' and coalesce((rules->>'auto_accept_whey')::boolean,false) then perform private.auto_accept_whey(eid); end if;
 elsif action_name='allocation' then
 insert into public.consumption values(eid,coop,(p->>'input_lot_id')::uuid,(p->>'output_lot_id')::uuid,(p->>'quantity')::numeric,p->>'unit',wise_auth.uid(),dev,observed,now(),p->>'reason');
 elsif action_name in ('checkpoint','measurement','checklist','storage_inspection','note','sample','lab','stage','handover','calibration','complaint') then
 if not private.can_operate(coop,array['producer','supervisor']) then raise exception 'Recording permission required'; end if;
 select * into l from public.lot where id=(p->>'lot_id')::uuid and cooperative_id=coop;
 if l.id is null and action_name not in ('calibration') then raise exception 'Lot unavailable'; end if;
 -- New append-only evidence remains recordable after release; existing records cannot be edited.
 if l.id is not null and l.config_version_id<>cfg then raise exception 'Record configuration does not match lot'; end if;
 select c into definition from jsonb_array_elements(coalesce(rules->'checkpoints','[]')) c where c->>'key'=p->>'definition_key';
 if action_name='checkpoint' and definition is null then raise exception 'Unknown checkpoint'; end if;
 if action_name='checkpoint' and not (coalesce((rules->>'worker_problem_fix')::boolean,false) and exists(select 1 from public.deviation d where d.lot_id=l.id and d.category=p->>'definition_key' and d.closed_at is null)) and definition->>'stage' is distinct from coalesce((select se.stage from public.stage_event se where se.lot_id=l.id and se.observed_at<=observed order by se.observed_at desc,se.recorded_at desc limit 1),l.stage) then raise exception 'Checkpoint stage mismatch'; end if;
 if definition->>'min_plausible' is not null and (p->'values'->>'value')::numeric < (definition->>'min_plausible')::numeric then raise exception 'Value outside plausibility'; end if;
 if definition->>'max_plausible' is not null and (p->'values'->>'value')::numeric > (definition->>'max_plausible')::numeric then raise exception 'Value outside plausibility'; end if;
 if action_name='stage' then perform public.advance_stage(l.id,p->>'next_stage'); end if;
 if action_name='handover' then
 if l.type<>'batch' or l.state not in ('draft','in_production') or not exists(select 1 from public.membership where user_id=(p->>'next_producer')::uuid and cooperative_id=coop and status='active' and 'producer'=any(roles)) then raise exception 'Handover denied';end if;
 p:=p||jsonb_build_object('from',coalesce(l.facts->>'responsible_producer',l.producer_id::text),'to',p->>'next_producer');
 update public.lot set facts=facts||jsonb_build_object('responsible_producer',p->>'next_producer') where id=l.id;
 end if;
 if action_name='checkpoint' then
 if definition->>'responsible_role' is not null and not private.has_role(array[definition->>'responsible_role','supervisor']) then raise exception 'Checkpoint role required';end if;
 p:=jsonb_set(p,'{due_at}',to_jsonb(coalesce((select max(r.observed_at)+make_interval(secs=>coalesce((definition->>'interval_hours')::numeric,0)*3600) from public.operational_record r where r.lot_id=l.id and r.definition_key=p->>'definition_key' and r.observed_at<=observed and definition->>'interval_hours' is not null and r.observed_at>=coalesce((select max(se.observed_at) from public.stage_event se where se.lot_id=l.id and se.observed_at<=observed),l.observed_at)),coalesce((select max(se.observed_at) from public.stage_event se where se.lot_id=l.id and se.observed_at<=observed),l.observed_at)+make_interval(secs=>coalesce((definition->>'offset_hours')::numeric,0)*3600))));
 end if;
 insert into public.operational_record(id,cooperative_id,lot_id,kind,definition_key,config_version_id,payload,author_id,device_id,observed_at,due_at)
 values(eid,coop,l.id,action_name,p->>'definition_key',cfg,coalesce(p->'values',p),wise_auth.uid(),dev,observed,(p->>'due_at')::timestamptz);
 if definition is not null and ((p->'values'->>'value')::numeric<(definition->>'min')::numeric or (p->'values'->>'value')::numeric>(definition->>'max')::numeric) then
 insert into public.deviation(id,cooperative_id,lot_id,category,severity,issue,detected_value,author_id,device_id,observed_at) values(gen_random_uuid(),coop,l.id,p->>'definition_key',coalesce(definition->>'severity','major'),'Out-of-range measurement',p->'values',wise_auth.uid(),dev,observed);
 end if;
 update public.task set status='resolved' where lot_id=l.id and details->>'definition_key'=p->>'definition_key' and status='open';
 elsif action_name='problem_fix' then
 if not private.can_operate(coop,array['producer','supervisor']) then raise exception 'Recording permission required'; end if;
 select * into l from public.lot where id=(p->>'lot_id')::uuid and cooperative_id=coop;
 if l.id is null then raise exception 'Lot unavailable'; end if;
 if l.config_version_id<>cfg then raise exception 'Record configuration does not match lot'; end if;
 perform private.fix_problem(l.id,p->>'definition_key',p->>'corrective_action');
 elsif action_name='deviation' then
 insert into public.deviation(id,cooperative_id,lot_id,category,severity,issue,corrective_action,preventive_action,owner_id,due_at,author_id,device_id,observed_at)
 values(eid,coop,(p->>'lot_id')::uuid,p->>'category',p->>'severity',p->>'issue',p->>'corrective_action',p->>'preventive_action',(p->>'owner_id')::uuid,(p->>'due_at')::timestamptz,wise_auth.uid(),dev,observed);
 elsif action_name='training' then
 if not exists(select 1 from public.training_module where id=(p->>'module_id')::uuid and config_version_id=cfg and effective_at<=observed) then raise exception 'Training module unavailable'; end if;
 select tm.assessment into definition from public.training_module tm where tm.id=(p->>'module_id')::uuid;
 if jsonb_array_length(definition)=0 then raise exception 'Training assessment has not been configured'; end if;
 for item in select value from jsonb_array_elements(definition) loop
 if p->'answers'->>(item->>'key') is distinct from item->>'correct' then raise exception 'Training assessment not passed'; end if;
 end loop;
 insert into public.training_completion values(eid,coop,wise_auth.uid(),(p->>'module_id')::uuid,observed,100,(select case when tm.content->>'refresh_days' is null then null else observed+make_interval(days=>(tm.content->>'refresh_days')::integer) end from public.training_module tm where tm.id=(p->>'module_id')::uuid));
 elsif action_name='material_disposition' then
 perform private.record_material_disposition(eid,coop,dev,cfg,observed,p);
 elsif action_name='movement' then
 select * into l from public.lot where id=(p->>'lot_id')::uuid and cooperative_id=coop for update;
 if l.id is null then raise exception 'Lot unavailable'; end if;
 movement_type:=p->>'type'; movement_reason:=p->>'reason';
 if p->>'type' in ('sold','given','used','damaged') and coalesce((rules->>'jars_out')::boolean,false) and l.type='packaging' then
 -- Jars leaving stock: only released, in-date jars without a critical problem may be sold, given or used.
 if p->>'type'<>'damaged' and (l.state<>'released' or l.expires_at<=observed or l.expires_at<=now()) then raise exception 'Only released unexpired stock can leave'; end if;
 if p->>'type'<>'damaged' and exists(select 1 from public.deviation d where d.closed_at is null and d.severity='critical' and (d.lot_id=l.id or d.lot_id in (select batch_id from public.packaging_detail where lot_id=l.id))) then raise exception 'Resolve critical stock deviation before jars leave'; end if;
 movement_type:=case p->>'type' when 'sold' then 'sold' when 'damaged' then 'disposed' else 'distributed' end;
 movement_reason:='jars '||(p->>'type')||coalesce(': '||nullif(trim(p->>'reason'),''),'');
 elsif p->>'type' not in ('lost','disposed','sample','adjusted') then raise exception 'Unsupported manual movement'; end if;
 q:=(p->>'quantity')::numeric;
 if q=0 or (movement_type<>'adjusted' and q>=0) or length(coalesce(movement_reason,''))<3 or p->>'unit'<>l.unit then raise exception 'Invalid movement'; end if;
 if public.lot_available(l.id)+q<0 then raise exception 'Movement exceeds stock'; end if;
 insert into public.inventory_movement values(eid,coop,l.id,movement_type,q,p->>'unit',movement_reason,wise_auth.uid(),dev,observed,now());
 elsif action_name='sale' then
 select * into l from public.lot where id=(p->>'packaging_lot_id')::uuid and cooperative_id=coop for update;
 if l.state<>'released' or l.expires_at<=observed or l.expires_at<=now() then raise exception 'Only released unexpired stock can be sold'; end if;
 q:=(p->>'quantity')::numeric;
 if p->>'transaction_type'<>'return' and public.lot_available(l.id)<q then raise exception 'Sale exceeds stock'; end if;
 if p->>'currency'='USD' and (p->>'usd_rate')::numeric<>1 then raise exception 'USD rate must equal one'; end if;
 insert into public.sale values(eid,coop,l.id,p->>'transaction_type',q,p->>'customer_category',p->'customer_contact',(p->>'total')::numeric,p->>'currency',(p->>'usd_rate')::numeric,wise_auth.uid(),dev,observed,now());
 insert into public.inventory_movement values(gen_random_uuid(),coop,l.id,case when p->>'transaction_type'='return' then 'returned' when p->>'transaction_type'='sale' then 'sold' else 'distributed' end,case when p->>'transaction_type'='return' then q else -q end,'unit','transaction',wise_auth.uid(),dev,observed,now());
 elsif action_name='packaging' then
 select * into batch from public.lot where id=(p->>'batch_id')::uuid and cooperative_id=coop for update;
 if batch.type<>'batch' or (batch.state not in ('draft','in_production','awaiting_review') and not (batch.state='released' and coalesce((rules->>'auto_release')::boolean,false))) then raise exception 'Batch unavailable for packaging'; end if;
 q:=(p->>'package_count')::numeric*(p->>'size_kg')::numeric;
 code_value:='PL-'||(select code from public.cooperative where id=coop)||'-'||to_char(observed,'YYMMDD')||'-'||lpad(nextval('public.lot_code_sequence')::text,3,'0');
 if (p->>'best_before')::date>(observed::date+make_interval(days=>(rules->>'shelf_life_days')::integer))::date then raise exception 'Cannot extend best-before'; end if;
 insert into public.lot(id,cooperative_id,type,code,state,unit,initial_quantity,producer_id,device_id,config_version_id,observed_at,expires_at,facts) values(eid,coop,'packaging',code_value,'awaiting_review','unit',(p->>'package_count')::numeric,wise_auth.uid(),dev,cfg,observed,((p->>'best_before')::date+1)::timestamptz,p);
 -- Batch output mass is recorded once per packaging session before consuming into packaging.
 insert into public.inventory_movement values(gen_random_uuid(),coop,batch.id,'produced',q,'kg','packaged production',wise_auth.uid(),dev,observed,now());
 insert into public.consumption values(gen_random_uuid(),coop,batch.id,eid,q,'kg',wise_auth.uid(),dev,observed,now(),'packaging');
 insert into public.consumption values(gen_random_uuid(),coop,(p->>'packaging_material_id')::uuid,eid,(p->>'package_count')::numeric,'unit',wise_auth.uid(),dev,observed,now(),'packaging material');
 insert into public.packaging_detail(lot_id,cooperative_id,batch_id,packaging_material_id,package_type,size_kg,package_count,mass_kg,best_before,storage_location,label) values(eid,coop,batch.id,(p->>'packaging_material_id')::uuid,p->>'package_type',(p->>'size_kg')::numeric,(p->>'package_count')::integer,q,(p->>'best_before')::date,p->>'storage_location',coalesce(rules->'label_template','{}'));
 insert into public.inventory_movement values(gen_random_uuid(),coop,eid,'produced',(p->>'package_count')::numeric,'unit','packaging',wise_auth.uid(),dev,observed,now());
 if batch.state<>'released' then update public.lot set state='awaiting_review' where id=batch.id; end if;
 if coalesce((rules->>'auto_release')::boolean,false) then perform private.auto_release(batch.id,batch.state='released'); end if;
 else raise exception 'Unknown sync action'; end if;
 insert into public.sync_receipt values(eid,coop,wise_auth.uid(),dev,action_name,envelope,'synced',null,observed,now());
 exception when others then
 get stacked diagnostics err=MESSAGE_TEXT;
 insert into public.sync_receipt values(eid,coop,wise_auth.uid(),dev,action_name,envelope,'conflict',err,observed,now());
 insert into public.task(cooperative_id,kind,due_at,details,source_key) values(coop,'sync_conflict',now(),jsonb_build_object('receipt_id',eid,'error',err,'original',envelope),'conflict:'||eid);
 end;
 update public.device set last_sync_at=now() where id=dev;
 return jsonb_build_object('id',eid,'status',case when err is null then 'synced' else 'conflict' end,'error',err,'code',code_value);
end $$;
