import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { CashSessionService } from '../src/payments/cash-session.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { customerFixture as f, id, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

let harness: CustomerPostgresHarness;
beforeAll(async () => { harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 }); });
afterAll(async () => { await harness?.close(); });

it('preserves original cash and both confirmations while a separate drawer stays live; denies other sites and manager confirmations', async () => {
  const previous=randomUUID(), active=randomUUID(), role=randomUUID(), request=randomUUID();
  await harness.admin`INSERT INTO app.cash_sessions(id,organization_id,site_id,person_auth_user_id,opening_minor)
    VALUES(${previous},${f.atlas},${f.atlasOne},${f.atlasManager},10000)`;
  await harness.database.withIdentityWrite(f.atlasManager,tx=>tx.execute(sql`SELECT private.count_cash_session(${f.atlas}::uuid,${previous}::uuid,9000)`));
  await harness.database.withIdentityWrite(f.atlasManager,tx=>tx.execute(sql`SELECT private.note_cash_session_difference(${f.atlas}::uuid,${previous}::uuid,'Initial')`));
  await harness.admin`INSERT INTO app.cash_sessions(id,organization_id,site_id,person_auth_user_id) VALUES(${active},${f.atlas},${f.atlasOne},${f.atlasManager})`;
  const save=(actor:string,round:number,action:string,key=randomUUID(),amount:string|null=null,note:string|null=null)=>harness.database.withIdentityWrite(actor,tx=>tx.execute<{result:{state:string,id?:string}}>(sql`SELECT private.cash_handover_command(${f.atlas}::uuid,${previous}::uuid,${key}::uuid,${round},${action},${amount}::bigint,${note}) AS result`));
  const read=(actor:string,site=f.atlasOne,others=true)=>harness.database.withIdentity(actor,tx=>tx.execute<{result:{state:string;items:{id:string;handoverState:string;history:{action:string;note:string|null;countedMinor:string|null;expectedMinor:string|null}[]}[]}}>(sql`SELECT private.cash_handover_list(${f.atlas}::uuid,${site}::uuid,NULL,'all',${others}) AS result`));
  expect((await read(f.dualUser))[0]?.result.items).toEqual([]);
  expect((await read(f.zeroSiteManager))[0]?.result.state).toBe('denied');
  expect((await read(f.atlasManager,f.atlasTwo))[0]?.result.state).toBe('denied');
  expect((await save(f.atlasManager,1,'confirmed'))[0]?.result.state).toBe('denied');
  const first=await Promise.all([save(f.atlasOwner,1,'confirmed',request),save(f.atlasOwner,1,'confirmed',request)]);
  expect(first.map(result=>result[0]?.result.state)).toEqual(['saved','saved']);
  expect((await harness.admin`SELECT count(*)::int AS n FROM app.cash_handover_events WHERE session_id=${previous} AND round=1 AND action='confirmed'`)[0]?.n).toBe(1);
  expect((await save(f.atlasOwner,1,'reopened'))[0]?.result.state).toBe('conflict');
  expect((await save(f.atlasOwner,1,'reopened',randomUUID(),null,'Nouveau comptage'))[0]?.result.state).toBe('saved');
  expect((await save(f.dualUser,2,'counted',randomUUID(),'9500'))[0]?.result.state).toBe('denied');
  expect((await save(f.atlasManager,2,'counted',randomUUID(),'9500'))[0]?.result.state).toBe('saved');
  expect((await save(f.atlasOwner,2,'confirmed'))[0]?.result.state).toBe('conflict');
  expect((await save(f.atlasManager,2,'noted',randomUUID(),null,'Deuxième écart'))[0]?.result.state).toBe('saved');
  expect((await save(f.atlasOwner,2,'confirmed'))[0]?.result.state).toBe('saved');
  const result=(await read(f.atlasOwner))[0]?.result.items.find(x=>x.id===previous);
  expect(result?.handoverState).toBe('confirmed');
  expect(result?.history.map(x=>x.action)).toEqual(['counted','confirmed','reopened','counted','noted','confirmed']);
  expect(result?.history.filter(x=>x.action==='confirmed').map(x=>x.countedMinor)).toEqual(['9000','9500']);
  expect(result?.history.filter(x=>x.action==='confirmed').map(x=>x.note)).toEqual(['Initial','Deuxième écart']);
  expect((await harness.admin`SELECT counted_minor,expected_minor,note FROM app.cash_sessions WHERE id=${previous}`)[0]).toMatchObject({counted_minor:'9000',expected_minor:'10000',note:'Initial'});
  expect((await harness.admin`SELECT counted_at FROM app.cash_sessions WHERE id=${active}`)[0]?.counted_at).toBeNull();
  expect((await harness.admin`SELECT count(*)::int AS n FROM app.staff_notifications WHERE event_key=${'cash.handover.difference:'+previous}`)[0]?.n).toBe(1);
  await harness.admin`INSERT INTO app.staff_roles(id,organization_id,name) VALUES(${role},${f.atlas},'Manager remises')`;
  await harness.admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES(${role},'cash.handover.read')`;
  await harness.admin`UPDATE app.staff_memberships SET role=NULL,custom_role_id=${role} WHERE id=${id(30)}`;
  expect((await read(f.dualUser))[0]?.result.items.map(x=>x.id)).toContain(previous);
  expect((await read(f.dualUser,f.atlasTwo))[0]?.result.state).toBe('denied');
  expect((await read(f.dualUser,f.atlasOne,false))[0]?.result.state).toBe('denied');
  const service=new CashSessionService(harness.database,new RbacRolloutState(['cash.handover.read']));
  expect((await service.handovers({id:f.dualUser},f.atlas,f.atlasOne,{})).items.map(row=>row.id)).toContain(previous);
  await expect(service.handovers({id:f.dualUser},f.atlas,f.atlasTwo,{})).rejects.toThrow();
  await expect(service.handover({id:f.dualUser},f.atlas,previous,{round:2,action:'reopened',requestId:randomUUID(),note:'Non'})).rejects.toThrow();

  expect((await save(f.dualUser,2,'reopened',randomUUID(),null,'Non'))[0]?.result.state).toBe('denied');
  expect((await harness.database.withIdentity(f.dualUser,tx=>tx.execute(sql`SELECT id FROM app.cash_handover_events`))).length).toBe(0);
});

it('lets only the owner recount a reopened session after the collector lost the access',async()=>{
  const session=randomUUID();
  await harness.admin`INSERT INTO app.cash_sessions(id,organization_id,site_id,person_auth_user_id,opening_minor,counted_minor,expected_minor,counted_at,closed_at)
    VALUES(${session},${f.atlas},${f.atlasOne},${f.atlasManager},5000,5000,5000,now(),now())`;
  const save=async(actor:string,round:number,action:string,amount:string|null=null,note:string|null=null)=>(await harness.database.withIdentityWrite(actor,tx=>tx.execute<{result:{state:string}}>(sql`SELECT private.cash_handover_command(${f.atlas}::uuid,${session}::uuid,${randomUUID()}::uuid,${round},${action},${amount}::bigint,${note}) AS result`)))[0]?.result.state;
  const canCount=async()=>(await harness.database.withIdentity(f.atlasOwner,tx=>tx.execute<{result:{items:{id:string;canCount:boolean}[]}}>(sql`SELECT private.cash_handover_list(${f.atlas}::uuid,${f.atlasOne}::uuid,NULL,'all',true) AS result`)))[0]?.result.items.find(row=>row.id===session)?.canCount;
  expect(await save(f.atlasOwner,1,'confirmed')).toBe('saved');
  expect(await save(f.atlasOwner,1,'reopened',null,'Vérifier')).toBe('saved');
  expect(await canCount()).toBe(false);
  expect(await save(f.atlasOwner,2,'counted','4000')).toBe('denied');
  await harness.admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${id(33)}`;
  expect(await canCount()).toBe(true);
  expect(await save(f.atlasManager,2,'counted','4000')).toBe('denied');
  expect(await save(f.atlasOwner,2,'counted','4000')).toBe('saved');
  expect(await save(f.atlasOwner,2,'noted',null,'Accès retiré')).toBe('saved');
  expect(await save(f.atlasOwner,2,'confirmed')).toBe('saved');
});
