import { resolveScopeWithWorkspace } from '../src/customer-domain/scope/customer-scope.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { customerFixture as f, id } from './support/customer-test-fixtures.js';

let harness: CustomerPostgresHarness;
beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
}, 60_000);
afterAll(async () => harness?.close());
it('requires opt-in and active site assignment; recurring overnight shifts preserve wall time and are replay safe', async () => {
  const shift = randomUUID();
  const create = (actor: string, person: string, shiftId: string) =>
    harness.database.withIdentityWrite(actor, (tx) =>
      tx.execute<{ state: string }>(
        sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${person}::uuid,${shiftId}::uuid,'2027-01-04','18:00','01:00',true) AS state`,
      ),
    );
  expect((await create(f.atlasOwner, id(33), shift))[0]?.state).toBe(
    'disabled',
  );
  expect(
    (
      await harness.database.withIdentityWrite(f.atlasManager, (tx) =>
        tx.execute<{ saved: boolean }>(
          sql`SELECT private.set_schedule_enabled(${f.atlas}::uuid,true) AS saved`,
        ),
      )
    )[0]?.saved,
  ).toBe(false);
  expect(
    (
      await harness.database.withIdentityWrite(f.atlasOwner, (tx) =>
        tx.execute<{ saved: boolean }>(
          sql`SELECT private.set_schedule_enabled(${f.atlas}::uuid,true) AS saved`,
        ),
      )
    )[0]?.saved,
  ).toBe(true);
  expect((await create(f.atlasOwner, id(33), shift))[0]?.state).toBe('saved');
  expect((await create(f.atlasOwner, id(33), shift))[0]?.state).toBe('saved');
  expect((await create(f.atlasManager, id(33), shift))[0]?.state).toBe(
    'denied',
  );
  expect((await create(f.atlasOwner, id(35), randomUUID()))[0]?.state).toBe(
    'invalid',
  );
  const [week] = await harness.database.withIdentity(f.atlasManager, (tx) =>
    tx.execute<{ result: { shifts: unknown[] } }>(
      sql`SELECT private.read_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,'2027-01-11') AS result`,
    ),
  );
  expect(week?.result.shifts).toMatchObject([
    { start: '18:00', end: '01:00', day: '2027-01-11' },
  ]);
  expect(
    await harness.database.withIdentity(f.zeroSiteManager, (tx) =>
      tx.execute(sql`SELECT id FROM app.staff_schedule_shifts`),
    ),
  ).toHaveLength(0);
});

it('copies only missing occurrences and edits a single day independently of future changes', async () => {
  const series = randomUUID();
  const owner = (query: ReturnType<typeof sql>) =>
    harness.database.withIdentityWrite(f.atlasOwner, (tx) =>
      tx.execute<{
        state: string;
        copied: number;
        result: {
          shifts: {
            seriesId: string;
            start: string;
            end: string;
            day: string;
          }[];
        };
      }>(query),
    );
  expect(
    (
      await owner(
        sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${id(33)}::uuid,${series}::uuid,'2027-02-01','08:00','14:00',true) AS state`,
      )
    )[0]?.state,
  ).toBe('saved');
  const copyId = randomUUID();
  expect(
    (
      await owner(
        sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${id(33)}::uuid,${copyId}::uuid,'2027-02-02','09:00','15:00',false) AS state`,
      )
    )[0]?.state,
  ).toBe('saved');
  expect(
    (
      await owner(
        sql`SELECT private.copy_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,'2027-02-08') AS copied`,
      )
    )[0]?.copied,
  ).toBe(1);
  expect(
    (
      await owner(
        sql`SELECT private.copy_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,'2027-02-08') AS copied`,
      )
    )[0]?.copied,
  ).toBe(0);
  const change = (day: string, start: string, end: string, future: boolean) =>
    owner(
      sql`SELECT private.change_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${series}::uuid,${day}::date,${start}::time,${end}::time,${future},false) AS state`,
    );
  expect((await change('2027-02-22', '10:00', '12:00', false))[0]?.state).toBe(
    'saved',
  );
  expect((await change('2027-02-15', '16:00', '22:00', true))[0]?.state).toBe(
    'saved',
  );
  const at = async (day: string) =>
    (
      await owner(
        sql`SELECT private.read_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,${day}::date) AS result`,
      )
    )[0]?.result.shifts.find((s) => s.seriesId === series)?.start;
  expect(await at('2027-02-08')).toBe('08:00');
  expect(await at('2027-02-15')).toBe('16:00');
  expect(await at('2027-02-22')).toBe('10:00');
  expect(await at('2027-03-01')).toBe('16:00');

  const remove = (day: string, future: boolean) =>
    owner(
      sql`SELECT private.change_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${series}::uuid,${day}::date,NULL,NULL,${future},true) AS state`,
    );
  expect((await remove('2027-03-15', true))[0]?.state).toBe('saved');
  expect((await change('2027-03-01', '07:00', '13:00', true))[0]?.state).toBe(
    'saved',
  );
  expect(await at('2027-03-08')).toBe('07:00');
  expect(await at('2027-03-15')).toBeUndefined();
  expect((await remove('2027-03-08', false))[0]?.state).toBe('saved');
  expect((await change('2027-03-08', '09:00', '12:00', false))[0]?.state).toBe(
    'conflict',
  );
  expect(await at('2027-03-08')).toBeUndefined();
});

it('warns of overlapping shifts across sites, retains past shifts after staff leave, and denies cross-tenant reads',async()=>{
  const subject=id(32),first=randomUUID(),second=randomUUID(),old=randomUUID();
  const owner=(query:ReturnType<typeof sql>)=>harness.database.withIdentityWrite(f.atlasOwner,tx=>tx.execute<{state:string;result:{shifts:{seriesId:string;needsReplacement:boolean;overlaps:{siteName:string}[]}[]}}>(query));
  expect((await owner(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${subject}::uuid,${first}::uuid,'2027-03-22','08:00','16:00',true) AS state`))[0]?.state).toBe('saved');
  expect((await owner(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasTwo}::uuid,${subject}::uuid,${second}::uuid,'2027-03-22','12:00','18:00',true) AS state`))[0]?.state).toBe('saved');
  const [row]=await owner(sql`SELECT private.read_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,'2027-03-22') AS result`);
  expect(row?.result.shifts.find(shift=>shift.seriesId===first)?.overlaps).toMatchObject([{siteName:'Atlas Two',start:'12:00',end:'18:00'}]);
  const [foreign]=await owner(sql`SELECT private.read_staff_schedule_week(${f.rif}::uuid,${f.rifOnly}::uuid,'2027-03-22') AS result`);
  expect(foreign?.result).toBeNull();
  const managerWeek=async()=>(await harness.database.withIdentity(f.atlasManager,tx=>tx.execute<{result:{shifts:{seriesId:string;overlaps:{siteName:string}[]}[]}}>(sql`SELECT private.read_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,'2027-03-22') AS result`)))[0]?.result.shifts.find(shift=>shift.seriesId===first)?.overlaps;
  expect(await managerWeek()).toEqual([]);
  const assignment=randomUUID();
  await harness.admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES(${assignment},${f.atlas},${id(33)},${f.atlasTwo})`;
  try{expect(await managerWeek()).toMatchObject([{siteName:'Atlas Two'}]);}finally{await harness.admin`DELETE FROM app.site_assignments WHERE id=${assignment}`;}

  expect((await owner(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${id(30)}::uuid,${old}::uuid,'2020-01-06','08:00','16:00',true) AS state`))[0]?.state).toBe('saved');
  await harness.admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${id(30)}`;
  try{
    const [past]=await owner(sql`SELECT private.read_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,'2020-01-06') AS result`);
    const [future]=await owner(sql`SELECT private.read_staff_schedule_week(${f.atlas}::uuid,${f.atlasOne}::uuid,'2090-01-02') AS result`);
    expect(past?.result.shifts.find(shift=>shift.seriesId===old)?.needsReplacement).toBe(false);
    expect(future?.result.shifts.find(shift=>shift.seriesId===old)?.needsReplacement).toBe(true);
  }finally{await harness.admin`UPDATE app.staff_memberships SET revoked_at=NULL WHERE id=${id(30)}`;}
});

it('projects today for the owner and only the assigned staff member’s next shifts, with no schedule projection when disabled',async()=>{
 const day=(await harness.admin<{day:string}[]>`SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date::text AS day`)[0].day;
 const first=randomUUID(), second=randomUUID();
 const write=(query:ReturnType<typeof sql>)=>harness.database.withIdentityWrite(f.atlasOwner,tx=>tx.execute(query));
 await write(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${id(33)}::uuid,${first}::uuid,${day}::date,'06:00','14:00',false)`);
 await write(sql`SELECT private.create_staff_schedule_shift(${f.atlas}::uuid,${f.atlasOne}::uuid,${id(32)}::uuid,${second}::uuid,${day}::date,'14:00','22:00',false)`);
 const projection=(actor:string)=>harness.database.withIdentity(actor,tx=>resolveScopeWithWorkspace(tx,{id:actor},f.atlas,RbacRolloutState.disabled(),1000));
 const owner=await projection(f.atlasOwner);
 expect(owner.scheduleToday).toEqual(expect.arrayContaining([expect.objectContaining({id:first,start:'06:00'}),expect.objectContaining({id:second,start:'14:00'})]));
 const staff=await projection(f.atlasManager);
 expect(staff.scheduleToday).toEqual(expect.arrayContaining([expect.objectContaining({id:first})]));
 expect(staff.scheduleToday).not.toEqual(expect.arrayContaining([expect.objectContaining({id:second})]));
 await write(sql`SELECT private.set_schedule_enabled(${f.atlas}::uuid,false)`);
 expect((await projection(f.atlasOwner)).scheduleToday).toBeNull();
});
