import {randomUUID} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {customerFixture as f,id,startCustomerPostgres,type CustomerPostgresHarness} from './support/customer-postgres-harness.js';

let h:CustomerPostgresHarness;
beforeAll(async()=>{h=await startCustomerPostgres({isolation:'template',runtimeConnections:2});});
afterAll(async()=>{await h?.close();});
const site=f.atlasOne,staff=id(33);
async function write(query:ReturnType<typeof sql>){
 return (await h.database.withIdentityWrite(f.atlasOwner,tx=>tx.execute<{state:string}>(query)))[0]?.state;
}
async function history(actor:string,org=f.atlas,person:string|null=null,series:string|null=null,siteId:string|null=null){
 return (await h.database.withIdentity(actor,tx=>tx.execute<{value:{items:{oldStart:string;newStart:string;reason:string}[]}|null}>(sql`SELECT private.list_staff_schedule_history(${org}::uuid,${siteId}::uuid,${person}::uuid,${series}::uuid,NULL,NULL) AS value`)))[0]?.value;
}
async function reminders(actor:string,org=f.atlas){
 return (await h.database.withIdentity(actor,tx=>tx.execute<{value:{items:{id:string;end:string}[];delay:number|null}}>(sql`SELECT private.cash_shift_reminders(${org}::uuid) AS value`)))[0]?.value;
}
it('keeps all three before/after edits immutable and checks person, tenant and site at the database boundary',async()=>{
 await write(sql`SELECT private.set_schedule_enabled(${f.atlas}::uuid,true)::text AS state`);
 const series=randomUUID(),day='2090-03-01';
 expect(await write(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${site}::uuid,${staff}::uuid,${series}::uuid,${day}::date,'08:00','16:00',false) AS state`)).toBe('saved');
 for(const hour of ['09:00','10:00','11:00']){
   expect(await write(sql`WITH context AS MATERIALIZED (SELECT set_config('gymtrack.schedule_change_reason','Correction',true)) SELECT private.change_staff_schedule_shift(${f.atlas}::uuid,${site}::uuid,${series}::uuid,${day}::date,${hour}::time,'16:00',false,false) AS state FROM context`)).toBe('saved');
 }
 const owner=await history(f.atlasOwner,f.atlas,staff,series,site);
 expect(owner?.items).toHaveLength(3);
 expect(owner?.items.map(x=>[x.oldStart,x.newStart,x.reason])).toEqual([['10:00','11:00','Correction'],['09:00','10:00','Correction'],['08:00','09:00','Correction']]);
 expect((await history(f.atlasManager,f.atlas,staff,series,site))?.items).toHaveLength(3);
 expect(await history(f.dualUser,f.atlas,staff,series,site)).toBeNull();
 expect(await history(f.atlasManager,f.rif)).toBeNull();
 expect(await history(f.atlasManager,f.atlas,staff,series,f.atlasTwo)).toBeNull();
});
it('plans exactly one deadline, follows an earlier end, appears immediately when due, and disappears after counting',async()=>{
 await h.admin`UPDATE app.sites SET timezone='UTC' WHERE id=${site}`;
 const [t]=await h.admin<{day:string;start:string;later:string;soon:string}[]>`SELECT to_char((now()-interval '1 hour') AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,
   to_char((now()-interval '1 hour') AT TIME ZONE 'UTC','HH24:MI') AS start,
   to_char((now()+interval '2 hours') AT TIME ZONE 'UTC','HH24:MI') AS later,
   to_char((now()+interval '15 minutes') AT TIME ZONE 'UTC','HH24:MI') AS soon`;
 const series=randomUUID(),session=randomUUID();
 expect(await write(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${site}::uuid,${staff}::uuid,${series}::uuid,${t.day}::date,${t.start}::time,${t.later}::time,false) AS state`)).toBe('saved');
 expect((await reminders(f.atlasManager))?.items).toEqual([]);
 await h.admin`INSERT INTO app.cash_sessions(id,organization_id,site_id,person_auth_user_id,opening_minor,opened_at) VALUES(${session},${f.atlas},${site},${f.atlasManager},0,now()-interval '2 hours')`;
 const future=await reminders(f.atlasManager);
 expect(future?.items).toEqual([]);
 expect(future?.delay).toBeGreaterThan(60*60*1000);
 expect(await write(sql`SELECT private.change_staff_schedule_shift(${f.atlas}::uuid,${site}::uuid,${series}::uuid,${t.day}::date,${t.start}::time,${t.soon}::time,false,false) AS state`)).toBe('saved');
 const due=await reminders(f.atlasManager);
 expect(due?.items).toHaveLength(1);
 expect((await reminders(f.atlasManager))?.items[0]?.id).toBe(due?.items[0]?.id);
 expect((await reminders(f.dualUser))?.items).toEqual([]);
 expect((await reminders(f.atlasManager,f.rif))?.items).toEqual([]);
 await h.admin`UPDATE app.cash_sessions SET counted_minor=0,expected_minor=0,counted_at=now(),closed_at=now() WHERE id=${session}`;
 expect((await reminders(f.atlasManager))?.items).toEqual([]);
});

it('reminds again at the last end of a split day',async()=>{
 const organization=f.atlas,splitSite=f.atlasOne,session=randomUUID();
 const [t]=await h.admin<{firstDay:string;firstStart:string;firstEnd:string;nextDay:string;nextStart:string;soonEnd:string;laterEnd:string}[]>`SELECT
   to_char((now()-interval '5 hours') AT TIME ZONE 'UTC','YYYY-MM-DD') AS "firstDay",to_char((now()-interval '5 hours') AT TIME ZONE 'UTC','HH24:MI') AS "firstStart",
   to_char((now()-interval '4 hours') AT TIME ZONE 'UTC','HH24:MI') AS "firstEnd",to_char((now()-interval '3 hours') AT TIME ZONE 'UTC','YYYY-MM-DD') AS "nextDay",
   to_char((now()-interval '3 hours') AT TIME ZONE 'UTC','HH24:MI') AS "nextStart",to_char((now()+interval '20 minutes') AT TIME ZONE 'UTC','HH24:MI') AS "soonEnd",
   to_char((now()+interval '3 hours') AT TIME ZONE 'UTC','HH24:MI') AS "laterEnd"`;
 await h.admin`UPDATE app.sites SET timezone='UTC' WHERE id=${splitSite}`;
 await h.admin`DELETE FROM app.staff_schedule_shifts WHERE organization_id=${organization} AND site_id=${splitSite} AND staff_membership_id=${staff}`;
 const first=randomUUID(),next=randomUUID();
 expect(await write(sql`SELECT private.create_staff_schedule_shift(${organization}::uuid,${splitSite}::uuid,${staff}::uuid,${first}::uuid,${t.firstDay}::date,${t.firstStart}::time,${t.firstEnd}::time,false) AS state`)).toBe('saved');
 expect(await write(sql`SELECT private.create_staff_schedule_shift(${organization}::uuid,${splitSite}::uuid,${staff}::uuid,${next}::uuid,${t.nextDay}::date,${t.nextStart}::time,${t.laterEnd}::time,false) AS state`)).toBe('saved');
 await h.admin`INSERT INTO app.cash_sessions(id,organization_id,site_id,person_auth_user_id,opening_minor,opened_at) VALUES(${session},${organization},${splitSite},${f.atlasManager},0,now()-interval '5 hours')`;
 const between=await reminders(f.atlasManager);
 expect(between?.items).toHaveLength(1);
 expect(between?.delay).toBeGreaterThan(60*60*1000);
 expect(await write(sql`SELECT private.change_staff_schedule_shift(${organization}::uuid,${splitSite}::uuid,${next}::uuid,${t.nextDay}::date,${t.nextStart}::time,${t.soonEnd}::time,false,false) AS state`)).toBe('saved');
 const last=await reminders(f.atlasManager);
 expect(last?.items).toHaveLength(1);
 expect(last?.items[0]?.id).not.toBe(between?.items[0]?.id);
 expect(last?.delay).toBeNull();
 await h.admin`UPDATE app.cash_sessions SET counted_minor=0,expected_minor=0,counted_at=now(),closed_at=now() WHERE id=${session}`;
 expect((await reminders(f.atlasManager))?.items).toEqual([]);
});

it('follows the newly accepted swap, never the previous end',async()=>{
 const swapSite=f.atlasTwo;
 await h.admin`UPDATE app.sites SET timezone='UTC' WHERE id=${swapSite}`;
 await h.admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES(${randomUUID()},${f.atlas},${staff},${swapSite}),(${randomUUID()},${f.atlas},${id(30)},${swapSite})`;
 const role=randomUUID(),a=randomUUID(),b=randomUUID(),request=randomUUID(),sessionA=randomUUID(),sessionB=randomUUID();
 await h.admin`INSERT INTO app.staff_roles(id,organization_id,name) VALUES(${role},${f.atlas},'Own schedule')`;
 await h.admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES(${role},'schedule.read'),(${role},'schedule.own.edit')`;
 await h.admin`UPDATE app.staff_memberships SET role=NULL,custom_role_id=${role} WHERE id=${staff}`;
 const [t]=await h.admin<{day:string;start:string;soon:string;later:string}[]>`SELECT to_char((now()+interval '5 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,
   to_char((now()+interval '5 minutes') AT TIME ZONE 'UTC','HH24:MI') AS start,to_char((now()+interval '25 minutes') AT TIME ZONE 'UTC','HH24:MI') AS soon,
   to_char((now()+interval '90 minutes') AT TIME ZONE 'UTC','HH24:MI') AS later`;
 expect(await write(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${swapSite}::uuid,${staff}::uuid,${a}::uuid,${t.day}::date,${t.start}::time,${t.soon}::time,false) AS state`)).toBe('saved');
 expect(await write(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${swapSite}::uuid,${id(30)}::uuid,${b}::uuid,${t.day}::date,${t.start}::time,${t.later}::time,false) AS state`)).toBe('saved');
 await h.admin`INSERT INTO app.cash_sessions(id,organization_id,site_id,person_auth_user_id,opening_minor) VALUES(${sessionA},${f.atlas},${swapSite},${f.atlasManager},0),(${sessionB},${f.atlas},${swapSite},${f.dualUser},0)`;
 expect((await reminders(f.atlasManager))?.items).toHaveLength(1);
 expect((await reminders(f.dualUser))?.items).toHaveLength(0);
 const proposal=await h.database.withIdentityWrite(f.atlasManager,tx=>tx.execute<{state:string}>(sql`SELECT private.propose_staff_schedule_request(${f.atlas}::uuid,${request}::uuid,'swap',${swapSite}::uuid,${a}::uuid,${t.day}::date,${id(30)}::uuid,NULL,NULL,${swapSite}::uuid,${b}::uuid,${t.day}::date,'Échange') AS state`));
 expect(proposal[0]?.state).toBe('pending');
 const accepted=await h.database.withIdentityWrite(f.dualUser,tx=>tx.execute<{state:string}>(sql`SELECT private.respond_staff_schedule_request(${f.atlas}::uuid,${request}::uuid,'accept') AS state`));
 expect(accepted[0]?.state).toBe('accepted');
 expect((await reminders(f.atlasManager))?.items).toHaveLength(0);
 expect((await reminders(f.dualUser))?.items).toHaveLength(1);
});
