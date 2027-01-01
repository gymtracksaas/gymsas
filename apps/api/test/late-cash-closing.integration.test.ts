import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { ConfigService } from '@nestjs/config';
import { CashCommandService } from '../src/payments/cash-command.service.js';
import { CashSessionService } from '../src/payments/cash-session.service.js';
import { bindStaffAdminScope } from '../src/staff/staff-scope.js';
import { resolveScope } from '../src/customer-domain/scope/customer-scope.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { customerFixture as f,id,startCustomerPostgres,type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

let harness:CustomerPostgresHarness;
beforeAll(async()=>{harness=await startCustomerPostgres({isolation:'template',runtimeConnections:2});});
afterAll(async()=>{await harness?.close();});

it('keeps overdue drawers live, deduplicates late notices, and exceptionally closes a revoked collector without changing attribution',async()=>{
  const member=randomUUID(),plan=randomUUID(),membership=randomUUID(),period=randomUUID();
  await harness.admin.begin(async tx=>{
    await tx`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,status) VALUES(${member},${f.atlas},${f.atlasOne},'Exceptional','Fixture','active')`;
    await tx`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES(${plan},${f.atlas},'Exceptional plan',1,2000)`;
    await tx`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES(${membership},${f.atlas},${f.atlasOne},${member},${plan},'2026-12-01','2026-12-31')`;
    await tx`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES(${period},${f.atlas},${f.atlasOne},${member},${membership},'2026-12-01','2027-01-01','2026-12-01',200000)`;
  });
  const payment=await new CashCommandService(harness.database,new ConfigService()).collect({id:f.atlasManager},f.atlas,`exceptional-${randomUUID()}`,{periodId:period,amountMinor:'200000'});
  if(!('id' in payment))throw Error('Expected payment');
  const [linked]=await harness.admin`SELECT link.session_id FROM app.cash_session_movements link JOIN app.cash_movements movement ON movement.id=link.movement_id WHERE movement.payment_id=${payment.id}`;
  const session=linked.session_id;
  await harness.admin`UPDATE app.cash_sessions SET opened_at=now()-interval '2 days' WHERE id=${session}`;
  const configure=(actor:string)=>harness.database.withIdentityWrite(actor,tx=>tx.execute<{result:{state:string}}>(sql`SELECT private.set_cash_closing_time(${f.atlas}::uuid,${f.atlasOne}::uuid,'01:00') AS result`));
  expect((await configure(f.atlasManager))[0]?.result.state).toBe('denied');
  expect((await configure(f.atlasOwner))[0]?.result.state).toBe('saved');
  const [boundary]=await harness.admin`SELECT ('2026-12-01 00:30'::timestamp AT TIME ZONE 'Africa/Casablanca') <
    private.cash_closing_deadline('2026-11-30 20:00'::timestamp AT TIME ZONE 'Africa/Casablanca','Africa/Casablanca','01:00') AS early`;
  expect(boundary?.early).toBe(true);
  const read=(actor:string,site=f.atlasOne)=>harness.database.withIdentity(actor,tx=>tx.execute<{result:{state:string;sessions:{id:string;late:boolean;exceptional:boolean;expectedMinor:string|null}[]}}>(sql`SELECT private.cash_late_overview(${f.atlas}::uuid,${site}::uuid) AS result`));
  expect((await read(f.atlasManager))[0]?.result.sessions).toMatchObject([{id:session,late:true,exceptional:false,expectedMinor:null}]);
  expect((await read(f.atlasOwner))[0]?.result.sessions).toMatchObject([{id:session,late:true,exceptional:false,expectedMinor:null}]);
  expect((await read(f.zeroSiteManager))[0]?.result.state).toBe('denied');
  const sync=(actor:string)=>harness.database.withIdentityWrite(actor,tx=>tx.execute(sql`SELECT private.sync_cash_late_notices(${f.atlas}::uuid)`));
  await Promise.all([sync(f.atlasManager),sync(f.atlasOwner)]);
  await sync(f.atlasOwner);
  const noticeRows=await harness.admin`SELECT staff_membership_id FROM app.staff_notifications WHERE event_key=${'cash.session.late:'+session}`;
  expect(noticeRows.map(row=>row.staff_membership_id).sort()).toEqual([id(32),id(33)].sort());
  expect((await harness.admin`SELECT counted_at FROM app.cash_sessions WHERE id=${session}`)[0]?.counted_at).toBeNull();
  const exceptional=(actor:string,action:string,amount:string|null=null,note:string|null=null)=>harness.database.withIdentityWrite(actor,tx=>tx.execute<{result:{state:string;expectedMinor:string;countedMinor:string}}>(sql`SELECT private.cash_exceptional_closing(${f.atlas}::uuid,${session}::uuid,${action},${amount}::bigint,${note}) AS result`));
  expect((await exceptional(f.atlasManager,'count','190000'))[0]?.result.state).toBe('denied');
  expect((await exceptional(f.atlasOwner,'count','190000'))[0]?.result.state).toBe('conflict');
  await harness.admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${id(33)}`;
  expect((await read(f.atlasOwner))[0]?.result.sessions).toMatchObject([{id:session,exceptional:true,expectedMinor:null}]);
  expect((await exceptional(f.atlasOwner,'count','190000'))[0]?.result).toMatchObject({state:'counted',expectedMinor:'200000',countedMinor:'190000'});
  expect((await exceptional(f.atlasOwner,'close',null,''))[0]?.result.state).toBe('conflict');
  expect((await exceptional(f.atlasOwner,'close',null,'Accès retiré'))[0]?.result.state).toBe('closed');
  const [historical]=await harness.admin`SELECT person_auth_user_id,counted_by_auth_user_id,exceptional_reason,note,closed_at FROM app.cash_sessions WHERE id=${session}`;
  expect(historical).toMatchObject({person_auth_user_id:f.atlasManager,counted_by_auth_user_id:f.atlasOwner,exceptional_reason:'Accès retiré',note:'Accès retiré'});
  expect(historical?.closed_at).not.toBeNull();
  expect((await harness.admin`SELECT movement.person_auth_user_id, movement.amount_minor FROM app.cash_session_movements link JOIN app.cash_movements movement ON movement.id=link.movement_id WHERE link.session_id=${session}`)[0]).toMatchObject({person_auth_user_id:f.atlasManager,amount_minor:'200000'});
  expect((await harness.admin`SELECT count(*)::int AS n FROM app.cash_handover_events WHERE session_id=${session}`)[0]?.n).toBe(0);
});

it('links a later cancellation to frozen closed cash and records a returned amount independently',async()=>{
  const person={id:f.dualUser},owner={id:f.atlasOwner};
  const member=randomUUID(),plan=randomUUID(),membership=randomUUID(),period=randomUUID();
  await harness.admin.begin(async tx=>{
    await tx`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,status) VALUES(${member},${f.atlas},${f.atlasOne},'Late','Fixture','active')`;
    await tx`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES(${plan},${f.atlas},'Late plan',1,250)`;
    await tx`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES(${membership},${f.atlas},${f.atlasOne},${member},${plan},'2026-12-01','2026-12-31')`;
    await tx`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES(${period},${f.atlas},${f.atlasOne},${member},${membership},'2026-12-01','2027-01-01','2026-12-01',25000)`;
  });
  const cash=new CashCommandService(harness.database,new ConfigService());
  const sessions=new CashSessionService(harness.database);
  const payment=await cash.collect(person,f.atlas,`late-collect-${randomUUID()}`,{periodId:period,amountMinor:'25000'});
  if(!('id' in payment))throw Error('Expected payment receipt');
  const current=await sessions.current(person,f.atlas,f.atlasOne);
  if(current.state!=='open')throw Error('Expected session');
  expect((await sessions.count(person,f.atlas,current.id,{amountMinor:'25000'})).state).toBe('closed');
  await cash.correct(owner,f.atlas,`late-correct-${randomUUID()}`,payment.id,{reason:'Annulation après clôture'});
  const waiting=(await sessions.current(owner,f.atlas,f.atlasOne)).lateOverview;
  expect(waiting?.corrections).toMatchObject([{sessionId:current.id,paymentId:payment.id,amountMinor:'25000',returnedMinor:'0'}]);
  const requestId=randomUUID();
  await sessions.authorizeReturn(owner,f.atlas,{requestId,paymentId:payment.id,staffMembershipId:id(30),siteId:f.atlasOne,amountMinor:'25000'});
  await harness.database.withIdentityWrite(f.atlasOwner,async tx=>{
    const scope=await resolveScope(tx,f.atlasOwner,f.atlas);
    await bindStaffAdminScope(tx,scope);
    await tx.execute(sql`UPDATE app.site_assignments SET revoked_at=now() WHERE organization_id=${f.atlas}::uuid AND staff_membership_id=${id(30)}::uuid AND site_id=${f.atlasOne}::uuid`);
  });
  expect((await harness.admin`SELECT state FROM app.cash_return_authorizations WHERE id=${requestId}`)[0]?.state).toBe('revoked');
  await cash.giveBack(owner,f.atlas,`late-return-${randomUUID()}`,payment.id,{amountMinor:'25000',staffMembershipId:id(32),source:'other'});
  const done=(await sessions.current(owner,f.atlas,f.atlasOne)).lateOverview;
  expect(done?.corrections).toMatchObject([{sessionId:current.id,paymentId:payment.id,amountMinor:'25000',returnedMinor:'25000',source:'other'}]);
  expect((await harness.admin`SELECT counted_minor,expected_minor FROM app.cash_sessions WHERE id=${current.id}`)[0]).toMatchObject({counted_minor:'25000',expected_minor:'25000'});
});

it('closes a drawer that was counted with a difference before the collector lost the access',async()=>{
  const session=randomUUID();
  const exceptional=async(action:string,amount:string|null,reason:string|null)=>(await harness.database.withIdentityWrite(f.atlasOwner,tx=>tx.execute<{result:{state:string}}>(sql`SELECT private.cash_exceptional_closing(${f.atlas}::uuid,${session}::uuid,${action},${amount}::bigint,${reason}) AS result`)))[0]?.result.state;
  const overview=async()=>(await harness.database.withIdentity(f.atlasOwner,tx=>tx.execute<{result:{sessions:{id:string;exceptional:boolean;countedMinor:string|null;expectedMinor:string|null}[]}}>(sql`SELECT private.cash_late_overview(${f.atlas}::uuid,${f.atlasOne}::uuid) AS result`)))[0]?.result.sessions.find(row=>row.id===session);
  await harness.admin`UPDATE app.staff_memberships SET revoked_at=NULL WHERE id=${id(33)}`;
  await harness.admin`INSERT INTO app.cash_sessions(id,organization_id,site_id,person_auth_user_id,opening_minor,counted_minor,expected_minor,counted_at)
    VALUES(${session},${f.atlas},${f.atlasOne},${f.atlasManager},5000,4000,5000,now())`;
  expect(await overview()).toMatchObject({exceptional:false,countedMinor:null,expectedMinor:null});
  expect(await exceptional('close',null,'Parti')).toBe('conflict');
  await harness.admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${id(33)}`;
  expect(await overview()).toMatchObject({exceptional:true,countedMinor:'4000',expectedMinor:'5000'});
  expect(await exceptional('count','4500',null)).toBe('conflict');
  expect(await exceptional('close',null,'Parti')).toBe('closed');
  expect((await harness.admin`SELECT counted_minor,expected_minor,counted_by_auth_user_id,exceptional_reason FROM app.cash_sessions WHERE id=${session}`)[0])
    .toMatchObject({counted_minor:'4000',expected_minor:'5000',counted_by_auth_user_id:null,exceptional_reason:'Parti'});
});
