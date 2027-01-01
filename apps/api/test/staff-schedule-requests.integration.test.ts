import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll,beforeAll,expect,it } from 'vitest';
import { customerFixture as f,id,startCustomerPostgres,type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

let harness:CustomerPostgresHarness;
beforeAll(async()=>{harness=await startCustomerPostgres({isolation:'template',runtimeConnections:2});});
afterAll(async()=>{await harness?.close();});
const ownRole=randomUUID(),assignment=randomUUID();
const actor=id(33),colleague=id(30),owner=id(32);
const site1=f.atlasOne,site2=f.atlasTwo;
async function state(actorId:string,query:ReturnType<typeof sql>){
  return (await harness.database.withIdentityWrite(actorId,tx=>tx.execute<{state:string}>(query)))[0]?.state;
}
async function create(site:string,person:string,key:string,date:string,start:string,end:string){
  expect(await state(f.atlasOwner,sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${site}::uuid,${person}::uuid,${key}::uuid,${date}::date,${start}::time,${end}::time,false) AS state`)).toBe('saved');
}
async function propose(request:string,source:string,day:string,recipient:string,kind='replacement',targetSite:string|null=null,targetSeries:string|null=null,targetDay:string|null=null,from:string|null='19:00',until:string|null='22:00',site=site1){
  return state(f.atlasManager,sql`SELECT private.propose_staff_schedule_request(${f.atlas}::uuid,${request}::uuid,${kind},${site}::uuid,${source}::uuid,${day}::date,${recipient}::uuid,${from}::time,${until}::time,${targetSite}::uuid,${targetSeries}::uuid,${targetDay}::date,'Test') AS state`);
}
async function respond(actorId:string,request:string,action='accept'){
  return state(actorId,sql`SELECT private.respond_staff_schedule_request(${f.atlas}::uuid,${request}::uuid,${action}) AS state`);
}
async function shifts(site:string,day:string){
  const [row]=await harness.database.withIdentity(f.atlasOwner,tx=>tx.execute<{result:{shifts:{staffId:string;day:string;start:string;end:string}[]}}>(sql`SELECT private.read_staff_schedule_week(${f.atlas}::uuid,${site}::uuid,(${day}::date-(extract(isodow FROM ${day}::date)::int-1))) AS result`));
  return row?.result.shifts.filter(s=>s.day===day).map(s=>[s.staffId,s.start,s.end])??[];
}

it('allows own-only edits, preserves cash, rejects simultaneous duplicate acceptance and retains the original worked section',async()=>{
  await harness.database.withIdentityWrite(f.atlasOwner,tx=>tx.execute(sql`SELECT private.set_schedule_enabled(${f.atlas}::uuid,true)`));
  await harness.admin`INSERT INTO app.staff_roles(id,organization_id,name) VALUES(${ownRole},${f.atlas},'Own shifts')`;
  await harness.admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES(${ownRole},'schedule.read'),(${ownRole},'schedule.own.edit')`;
  await harness.admin`UPDATE app.staff_memberships SET role=NULL,custom_role_id=${ownRole} WHERE id=${actor}`;
  await harness.admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES(${randomUUID()},${f.atlas},${actor},${site2}),(${assignment},${f.atlas},${colleague},${site2})`;
  const source=randomUUID(),other=randomUUID(),day='2090-01-02';
  await create(site1,actor,source,day,'16:00','22:00');
  await create(site1,colleague,other,'2090-01-03','08:00','12:00');
  expect(await state(f.atlasManager,sql`SELECT private.change_own_staff_schedule_shift(${f.atlas}::uuid,${site1}::uuid,${other}::uuid,'2090-01-03','09:00','12:00',false,false) AS state`)).toBe('denied');
  expect(await state(f.atlasManager,sql`SELECT private.change_own_staff_schedule_shift(${f.atlas}::uuid,${site1}::uuid,${source}::uuid,${day}::date,'16:00','22:00',false,false) AS state`)).toBe('saved');
  const drawer=randomUUID();
  await harness.admin`INSERT INTO app.cash_sessions(id,organization_id,site_id,person_auth_user_id,opening_minor) VALUES(${drawer},${f.atlas},${site1},${f.atlasManager},10000)`;
  const first=randomUUID(),second=randomUUID();
  expect(await propose(first,source,day,colleague)).toBe('pending');
  expect(await propose(first,source,day,colleague)).toBe('pending');
  expect(await propose(second,source,day,owner)).toBe('pending');
  expect(await shifts(site1,day)).toEqual([[actor,'16:00','22:00']]);
  const outcomes=await Promise.all([respond(f.dualUser,first),respond(f.atlasOwner,second)]);
  expect(outcomes.sort()).toEqual(['accepted','stale']);
  const winner=(await harness.admin`SELECT recipient_staff_id,id FROM app.staff_schedule_requests WHERE organization_id=${f.atlas} AND state='accepted'`)[0];
  expect(await shifts(site1,day)).toEqual([[actor,'16:00','19:00'],[winner.recipient_staff_id,'19:00','22:00']]);
  expect((await harness.admin`SELECT person_auth_user_id,counted_at,opening_minor FROM app.cash_sessions WHERE id=${drawer}`)[0]).toMatchObject({person_auth_user_id:f.atlasManager,counted_at:null,opening_minor:'10000'});
  expect((await harness.admin`SELECT count(*)::int AS n FROM app.staff_notifications WHERE event_key=${'schedule.request:'+first}`)[0]?.n).toBe(1);
  expect(await respond(f.zeroSiteManager,first)).toBe('denied');
});

it('swaps across assigned sites as one operation; refusal, cancellation, edit and revoked site do not change the requested pair',async()=>{
  const day='2090-02-01',next='2090-02-02',a=randomUUID(),b=randomUUID();
  await create(site1,actor,a,day,'16:00','22:00');
  await create(site2,colleague,b,next,'08:00','12:00');
  const first=randomUUID();
  expect(await propose(first,a,day,colleague,'swap',site2,b,next,null,null)).toBe('pending');
  expect(await respond(f.dualUser,first,'refuse')).toBe('refused');
  expect(await shifts(site1,day)).toEqual([[actor,'16:00','22:00']]);
  const second=randomUUID();
  expect(await propose(second,a,day,colleague,'swap',site2,b,next,null,null)).toBe('pending');
  expect(await respond(f.atlasManager,second,'cancel')).toBe('cancelled');
  expect(await shifts(site2,next)).toEqual([[colleague,'08:00','12:00']]);
  const third=randomUUID();
  expect(await propose(third,a,day,colleague,'swap',site2,b,next,null,null)).toBe('pending');
  await harness.admin`UPDATE app.site_assignments SET revoked_at=now() WHERE id=${assignment}`;
  expect(await respond(f.dualUser,third)).toBe('stale');
  expect(await shifts(site1,day)).toEqual([[actor,'16:00','22:00']]);
  await harness.admin`UPDATE app.site_assignments SET revoked_at=NULL WHERE id=${assignment}`;
  const fourth=randomUUID();
  expect(await propose(fourth,a,day,colleague,'swap',site2,b,next,null,null)).toBe('pending');
  expect(await state(f.atlasOwner,sql`SELECT private.change_staff_schedule_shift(${f.atlas}::uuid,${site2}::uuid,${b}::uuid,${next}::date,'09:00','12:00',false,false) AS state`)).toBe('saved');
  expect(await respond(f.dualUser,fourth)).toBe('stale');
  expect(await shifts(site1,day)).toEqual([[actor,'16:00','22:00']]);
  expect(await shifts(site2,next)).toEqual([[colleague,'09:00','12:00']]);
  const fifth=randomUUID();
  expect(await propose(fifth,a,day,colleague,'swap',site2,b,next,null,null)).toBe('pending');
  expect(await respond(f.dualUser,fifth)).toBe('accepted');
  expect(await shifts(site1,day)).toEqual([[colleague,'16:00','22:00']]);
  expect(await shifts(site2,next)).toEqual([[actor,'09:00','12:00']]);
  expect((await harness.admin`SELECT count(*)::int AS n FROM private.audit_events WHERE event_type='staff.schedule_swap_accepted' AND metadata->>'requestId'=${fifth}`)[0]?.n).toBe(2);
});

it('does not transfer time worked before accepting an in-progress replacement',async()=>{
  await harness.admin`UPDATE app.sites SET timezone='UTC' WHERE organization_id=${f.atlas} AND id=${site2}`;
  const [times]=await harness.admin`SELECT to_char((now()-interval '1 hour') AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,
    to_char((now()-interval '1 hour') AT TIME ZONE 'UTC','HH24:MI') AS begins,
    to_char((now()+interval '1 hour') AT TIME ZONE 'UTC','HH24:MI') AS ends`;
  const source=randomUUID(),request=randomUUID();
  await create(site2,actor,source,times.day,times.begins,times.ends);
  expect(await propose(request,source,times.day,colleague,'replacement',null,null,null,times.begins,times.ends,site2)).toBe('pending');
  const [before]=await harness.admin`SELECT clock_timestamp() AS time`;
  expect(await respond(f.dualUser,request)).toBe('accepted');
  const [receipt]=await harness.admin`SELECT applied_from,applied_until,requested_from FROM app.staff_schedule_requests WHERE id=${request}`;
  expect(new Date(receipt.applied_from).getTime()).toBeGreaterThanOrEqual(new Date(before.time).getTime());
  expect(new Date(receipt.applied_from).getTime()).toBeGreaterThan(new Date(receipt.requested_from).getTime());
  expect(new Date(receipt.applied_until).getTime()).toBeGreaterThan(new Date(receipt.applied_from).getTime());
  expect(await state(f.atlasManager,sql`SELECT private.change_own_staff_schedule_shift(${f.atlas}::uuid,${site2}::uuid,${source}::uuid,${times.day}::date,'08:00','09:00',false,false) AS state`)).toBe('conflict');
});

it('sends one notification per person for a copied week and keeps the end of a stopped series',async()=>{
  const week='2090-05-01',copied='2090-05-08',series=randomUUID();
  const notices=async(person:string)=>(await harness.admin`SELECT count(*)::int AS n FROM app.staff_notifications WHERE staff_membership_id=${person} AND event_key LIKE 'schedule.copied:%'`)[0]?.n;
  await create(site1,colleague,randomUUID(),week,'08:00','12:00');
  await create(site1,colleague,randomUUID(),week,'14:00','18:00');
  const copy=await harness.database.withIdentityWrite(f.atlasOwner,tx=>tx.execute<{copied:number}>(sql`SELECT private.copy_staff_schedule_week(${f.atlas}::uuid,${site1}::uuid,(${copied}::date-(extract(isodow FROM ${copied}::date)::int-1))) AS copied`));
  expect(copy[0]?.copied).toBe(2);
  expect(await notices(colleague)).toBe(1);
  expect(await notices(owner)).toBe(0);
  expect(await state(f.atlasOwner,sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${site1}::uuid,${colleague}::uuid,${series}::uuid,'2090-06-01','08:00','12:00',true) AS state`)).toBe('saved');
  const change=(day:string,remove:boolean)=>state(f.atlasOwner,sql`SELECT private.change_staff_schedule_shift(${f.atlas}::uuid,${site1}::uuid,${series}::uuid,${day}::date,'09:00','12:00',true,${remove}) AS state`);
  expect(await change('2090-06-22',true)).toBe('saved');
  expect(await change('2090-06-08',false)).toBe('saved');
  expect(await shifts(site1,'2090-06-15')).toEqual([[colleague,'09:00','12:00']]);
  expect(await shifts(site1,'2090-06-22')).toEqual([]);
});
