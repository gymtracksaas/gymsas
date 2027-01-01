import { type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { CashSessionService } from '../src/payments/cash-session.service.js';
import { exportFiles } from '../src/gym-export/export-files.js';
import { GymExportModule } from '../src/gym-export/gym-export.module.js';
import { CashCommandService } from '../src/payments/cash-command.service.js';
import { isQuoteChanged } from '../src/payments/quote.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import { seedPayments } from './performance/perf-seed.js';
import { customerHttpErrors } from './support/customer-http-test.js';
import { customerFixture, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { csvRecords, zipEntries } from './support/zip-entries.js';

const { atlas, atlasOwner, platformOnly } = customerFixture;
const PASSWORD = 'une bonne phrase de passe';

type Admin = CustomerPostgresHarness['admin'];

const passwordChecks = vi.fn<typeof fetch>(async (_url, init) => {
  const { email, password } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { email: string; password: string };
  return password === PASSWORD
    ? Response.json({ user: { id: email.replace('@example.test', '') } })
    : Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
});

async function createGym(admin: Admin, name: string) {
  const gym = {
    org: randomUUID(), owner: randomUUID(), manager: randomUUID(), cashier: randomUUID(), site: randomUUID(), plan: randomUUID(),
    member: randomUUID(), archived: randomUUID(), membership: randomUUID(), archivedMembership: randomUUID(),
  };
  const [ownerMembership, managerMembership, role] = [randomUUID(), randomUUID(), randomUUID()];
  await admin`INSERT INTO auth.users(id) VALUES (${gym.owner}), (${gym.manager}), (${gym.cashier})`;
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES (${gym.org},${name},${`export-${gym.org}`},'active')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES (${gym.site},${gym.org},'Centre')`;
  await admin`INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES (${role},${gym.org},'Caisse',1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id,permission_key) VALUES (${role},'payments.collect')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id,display_name,contact_email) VALUES
    (${ownerMembership},${gym.org},${gym.owner},'owner',NULL,'Karim Alaoui','karim@example.test'),
    (${managerMembership},${gym.org},${gym.manager},'manager',NULL,'Nadia','nadia@example.test'),
    (${randomUUID()},${gym.org},${gym.cashier},NULL,${role},'Omar','omar@example.test')`;
  await admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
    VALUES (${gym.org},${managerMembership},${gym.site})`;
  await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone) VALUES
    (${gym.member},${gym.org},${gym.site},'=1+1','سارة','+212600000001'),
    (${gym.archived},${gym.org},${gym.site},'Zoé',${name},'+212600000002')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
    VALUES (${gym.plan},${gym.org},'Mensuel',1,250)`;
  await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES
    (${gym.membership},${gym.org},${gym.site},${gym.member},${gym.plan},'2026-10-01','2026-10-31'),
    (${gym.archivedMembership},${gym.org},${gym.site},${gym.archived},${gym.plan},'2026-10-01','2026-10-31')`;
  await admin`INSERT INTO app.announcements(organization_id,created_by,title,body,withdrawn_at)
    VALUES (${gym.org},${ownerMembership},'Travaux',${`Annonce de ${name}`},now())`;
  return gym;
}

type Gym = Awaited<ReturnType<typeof createGym>>;

async function payGymtrack(admin: Admin, gym: { org: string }, planName: string) {
  const [subscription, valid, cancelled] = [randomUUID(), randomUUID(), randomUUID()];
  await admin`INSERT INTO app.gym_subscriptions(id,organization_id,plan_name,starts_at,ends_at)
    VALUES (${subscription},${gym.org},${planName},'2026-10-01','2027-10-01')`;
  await admin`INSERT INTO private.gym_subscription_payments(id,organization_id,subscription_id,amount_minor,paid_on,method_note,
      period_starts_on,new_ends_on,duration_months,started_from,recorded_by_auth_user_id,recorded_by_label,
      cancelled_at,cancelled_by_auth_user_id,cancelled_by_label,cancellation_reason) VALUES
    (${valid},${gym.org},${subscription},49900,'2026-10-02','Note interne virement','2026-10-01','2026-11-01',1,'payment_date',
      ${platformOnly},'admin-interne@example.test',NULL,NULL,NULL,NULL),
    (${cancelled},${gym.org},${subscription},10050,'2026-10-03','Note interne virement','2026-11-01','2026-12-01',1,'previous_end',
      ${platformOnly},'admin-interne@example.test',now(),${platformOnly},'admin-interne@example.test','Motif interne')`;
  await admin`INSERT INTO private.gym_subscription_extensions(organization_id,subscription_id,days,reason,created_by_auth_user_id,created_by_label)
    VALUES (${gym.org},${subscription},7,'Motif interne',${platformOnly},'admin-interne@example.test')`;
  return { valid, cancelled };
}

function amount(value: string | undefined): number {
  return Number(value?.replace(',', '').replace(/^'/, ''));
}

describe('gym export on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let app: INestApplication;
  let admin: Admin;

  beforeAll(async () => {
    vi.stubGlobal('fetch', passwordChecks);
    harness = await startCustomerPostgres({ isolation: 'template' });
    admin = harness.admin;
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true, ignoreEnvFile: true,
          load: [() => ({ SUPABASE_URL: 'https://auth.example.test', SUPABASE_PUBLISHABLE_KEY: 'synthetic' })],
        }),
        DatabaseModule, GymExportModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({ verify: async (token: string) => ({ id: token, email: `${token}@example.test` }) })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  beforeEach(() => passwordChecks.mockClear());

  const ask = (user: string, org: string, body: object = { password: PASSWORD }) =>
    request(app.getHttpServer()).post('/gym-export').set('Authorization', `Bearer ${user}`).set('X-Organization-Id', org).send(body);
  const download = async (user: string, org: string) => {
    const response = await ask(user, org).buffer(true).parse((source, done) => {
      const parts: Buffer[] = [];
      source.on('data', (part: Buffer) => parts.push(part));
      source.on('end', () => done(null, Buffer.concat(parts)));
    }).expect(200);
    return { headers: response.headers, bytes: response.body as Buffer, files: zipEntries(response.body as Buffer) };
  };
  const records = (files: Map<string, string>, name: string) => csvRecords(files.get(name) ?? '');
  const exportLines = (gym: Gym) => admin`SELECT actor_auth_user_id, history_category, metadata FROM private.audit_events
    WHERE organization_id = ${gym.org} AND event_type = 'settings.data_exported'`;

  it('exports answer history and reason only for the authorized gym',async()=>{
    const gym=await createGym(admin,'Answers export');
    const foreign=await createGym(admin,'Foreign answers');
    const key=randomUUID();
    await harness.database.withIdentityWrite(gym.owner,tx=>tx.execute(sql`SELECT private.record_member_answer(${gym.org}::uuid,${gym.member}::uuid,${key}::uuid,'not_returning','moved','Fait vérifié',true,true)`));
    const {files}=await download(gym.owner,gym.org);
    expect(records(files,'reponses-membres.csv')).toMatchObject([{'Réponse':'Ne revient pas','Motif':'Déménagement','Note':'Fait vérifié','Par':'Karim Alaoui','État':'Départ confirmé','Archivé le':expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)}]);
    expect(records((await download(foreign.owner,foreign.org)).files,'reponses-membres.csv')).toEqual([]);
  });

  it('exports schedule settings, wall hours and exceptions only to the owner of the gym',async()=>{
    const gym=await createGym(admin,'Planning export');
    const foreign=await createGym(admin,'Foreign planning');
    const [staff]=await admin<{id:string}[]>`SELECT id FROM app.staff_memberships WHERE organization_id=${gym.org} AND auth_user_id=${gym.manager}`;
    const series=randomUUID();
    await harness.database.withIdentityWrite(gym.owner,async(tx)=>{
      await tx.execute(sql`SELECT private.set_schedule_enabled(${gym.org}::uuid,true)`);
      await tx.execute(sql`SELECT private.create_staff_schedule_shift(${gym.org}::uuid,${gym.site}::uuid,${staff.id}::uuid,${series}::uuid,'2027-01-04','18:00','01:00',true)`);
      await tx.execute(sql`SELECT private.change_staff_schedule_shift(${gym.org}::uuid,${gym.site}::uuid,${series}::uuid,'2027-01-11','09:00','14:00',false,false)`);
    });
    const {files}=await download(gym.owner,gym.org);
    expect(records(files,'salle.csv')).toMatchObject([{'Planning activé':'Oui'}]);
    expect(records(files,'planning.csv')).toMatchObject([{'Série':series,'Personne':'Nadia','Début':'18:00:00','Fin':'01:00:00'}]);
    expect(records(files,'planning-exceptions.csv')).toMatchObject([{'Série':series,'Jour':'2027-01-11','Début':'09:00:00'}]);
    expect(records((await download(foreign.owner,foreign.org)).files,'planning.csv')).toEqual([]);
  });

  async function collectAndCancel(gym: Gym) {
    const user = { id: gym.owner };
    const periods = new FinancialWriteService(harness.database);
    const cash = new CashCommandService(harness.database, new ConfigService());
    const collect = async (membershipId: string, key: string) => {
      const period = await periods.period(user, gym.org, `export-period-${key}`, { membershipId, periodIndex: 0 });
      const payment = await cash.collect(user, gym.org, `export-collect-${key}`, { periodId: period.id, amountMinor: '25000' });
      if (isQuoteChanged(payment)) throw new Error('Unexpected quote change');
      return payment;
    };
    await collect(gym.membership, 'member-1');
    const cancelled = await collect(gym.archivedMembership, 'archived-1');
    await cash.correct(user, gym.org, 'export-cancel-key-1', cancelled.id, { reason: 'Mauvais membre' });
    const [owner] = await admin<{ id: string }[]>`SELECT id FROM app.staff_memberships
      WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
    await cash.giveBack(user, gym.org, 'export-return-key-1', cancelled.id, { amountMinor: '25000', staffMembershipId: owner?.id, source: 'drawer' });
    await admin`UPDATE app.customers SET archived_at = now() WHERE id = ${gym.archived}`;
  }

  it('exports the closed session, its additions and the recorded return with no data from another gym', async () => {
    const gym=await createGym(admin,'Session Export');
    const other=await createGym(admin,'Another Session');
    const service=new CashSessionService(harness.database);
    const user={id:gym.owner};
    await service.opening(user,gym.org,gym.site,{amountMinor:'10000'});
    await collectAndCancel(gym);
    const session=await service.current(user,gym.org,gym.site);
    if(session.state!=='open')throw new Error('Expected open cash session');
    const [owner]=await admin`SELECT id FROM app.staff_memberships WHERE organization_id=${gym.org} AND auth_user_id=${gym.owner}`;
    await service.adjust(user,gym.org,session.id,{requestId:randomUUID(),action:'added',giverId:owner.id,amountMinor:'10000',reason:'Réserve'});
    await service.count(user,gym.org,session.id,{amountMinor:'44000'});
    await service.note(user,gym.org,session.id,{note:'Écart constaté'});
    await service.handover(user,gym.org,session.id,{requestId:randomUUID(),round:1,action:'confirmed'});
    await service.handover(user,gym.org,session.id,{requestId:randomUUID(),round:1,action:'reopened',note:'Recompter'});
    const {files}=await download(gym.owner,gym.org);
    expect(records(files,'sessions-de-caisse.csv')).toMatchObject([{Session:session.id,'Fond initial (MAD)':'100,00','Ajouts nets (MAD)':'100,00','Compté (MAD)':'440,00','Attendu (MAD)':'450,00',Note:'Écart constaté'}]);
    expect(records(files,'remises-de-caisse.csv')).toMatchObject([{Session:session.id,Action:'Argent reçu','Compté (MAD)':'440,00','Attendu (MAD)':'450,00',Motif:'Écart constaté'},{Session:session.id,Action:'Réouverture',Motif:'Recompter'}]);
    expect(records(files,'ajustements-de-caisse.csv')).toMatchObject([{Session:session.id,'Montant (MAD)':'100,00',Motif:'Réserve'}]);
    expect(records(files,'autorisations-de-remboursement.csv')).toMatchObject([{'Montant (MAD)':'250,00','État':'Confirmé'}]);
    const foreign=await download(other.owner,other.org);
    expect(records(foreign.files,'sessions-de-caisse.csv')).toEqual([]);
    expect(records(foreign.files,'remises-de-caisse.csv')).toEqual([]);
    expect(records(foreign.files,'ajustements-de-caisse.csv')).toEqual([]);
  });

  it('exports active and stopped fee settings with exact prices, isolated by gym', async () => {
    const gym = await createGym(admin, 'Frais Export');
    const other = await createGym(admin, 'Autres frais');
    await admin`INSERT INTO app.organization_fees(organization_id,name,price_minor,required,repeatable,active)
      VALUES (${gym.org},'Inscription',5000,true,false,true),(${gym.org},'Carte',2500,false,true,false)`;
    const [fee] = await admin<{id:string}[]>`SELECT id FROM app.organization_fees WHERE organization_id=${gym.org} AND name='Inscription'`;
    const payment = randomUUID();
    await admin.begin(async tx => {
      await tx`INSERT INTO app.payments(id,organization_id,customer_id,line_count,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${payment},${gym.org},${gym.member},1,5000,now(),${gym.owner},${gym.site})`;
      await tx`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor)
        VALUES (${gym.org},${payment},1,'fee','Inscription',5000)`;
      await tx`INSERT INTO app.member_fee_payments(organization_id,customer_id,fee_id,payment_id,payment_position,name,quantity,unit_minor,amount_minor,once_only)
        VALUES (${gym.org},${gym.member},${fee!.id},${payment},1,'Inscription',1,5000,5000,true)`;
    });
    const { files } = await download(gym.owner, gym.org);
    expect(records(files,'paiements.csv')).toMatchObject([{ 'Numéro de reçu':'100','Nom complet':expect.any(String), 'Encaisseur sur reçu':expect.stringMatching(/\S/), 'Encaissé par':expect.stringMatching(/\S/) }]);
    expect(records(files, 'frais-payes.csv')).toMatchObject([{ Frais:'Inscription', Quantité:'1', 'Montant (MAD)':'50,00', 'Net (MAD)':'50,00', Paiement:payment }]);
    expect(records(files, 'frais.csv')).toMatchObject([
      { Nom: 'Inscription', 'Prix (MAD)': '50,00', Obligatoire: 'Oui', Fréquence: 'Une seule fois', État: 'Actif' },
      { Nom: 'Carte', 'Prix (MAD)': '25,00', Obligatoire: 'Non', Fréquence: 'Répétable', État: 'Arrêté' },
    ]);
    const foreign = await download(other.owner, other.org);
    expect(records(foreign.files, 'frais.csv')).toEqual([]);
    expect(records(foreign.files, 'frais-payes.csv')).toEqual([]);
    await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${payment},${gym.owner},'Erreur')`;
    expect(records((await download(gym.owner, gym.org)).files, 'frais-payes.csv')).toMatchObject([{ Paiement:payment,'Net (MAD)':'0,00',Statut:'Annulé' }]);
  });

  it('exports insurance dates, exact paid amount and its immutable payment reference', async () => {
    const gym = await createGym(admin, 'Assurance Export');
    const other = await createGym(admin, 'Autre assurance');
    const payment = randomUUID();
    await admin.begin(async (tx) => {
      await tx`INSERT INTO app.payments(id, organization_id, customer_id, line_count, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
        VALUES (${payment}, ${gym.org}, ${gym.member}, 1, 12500, now(), ${gym.owner}, ${gym.site})`;
      await tx`INSERT INTO app.payment_lines(organization_id, payment_id, position, kind, label, amount_minor)
        VALUES (${gym.org}, ${payment}, 1, 'insurance', 'Assurance', 12500)`;
      await tx`INSERT INTO app.member_insurance_periods(organization_id, customer_id, payment_id, payment_position, kind, price_minor, starts_on, ends_on)
        VALUES (${gym.org}, ${gym.member}, ${payment}, 1, 'yearly', 12500, '2027-03-15', '2028-03-14')`;
    });
    const { files } = await download(gym.owner, gym.org);
    expect(records(files, 'assurances.csv')).toMatchObject([{ 'Du': '2027-03-15', 'Au': '2028-03-14', 'Montant (MAD)': '125,00',
      'Montant net (MAD)': '125,00', 'Paiement': payment, 'État': 'Payée' }]);
    expect(records((await download(other.owner, other.org)).files, 'assurances.csv')).toEqual([]);
    await admin`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason)
      VALUES (${gym.org},${payment},${gym.owner},'Erreur')`;
    expect(records((await download(gym.owner, gym.org)).files, 'assurances.csv')).toMatchObject([{ 'Paiement': payment, 'Montant net (MAD)': '0,00', 'État': 'Annulée' }]);
  });

  it('gives the owner every file, with archived members and cancelled payments', async () => {
    const gym = await createGym(admin, 'Atlas Export');
    const other = await createGym(admin, 'Autre Salle');
    await collectAndCancel(gym);
    await admin`INSERT INTO app.organization_insurance_settings (organization_id, enabled, kind, price_minor, required)
      VALUES (${gym.org}, true, 'yearly', 12500, true), (${other.org}, true, 'calendar', 9000, false)`;
    const paid = await payGymtrack(admin, gym, 'Pro');
    const otherPaid = await payGymtrack(admin, other, 'Offre Voisine');

    const { headers, files } = await download(gym.owner, gym.org);

    expect(headers['content-type']).toBe('application/zip');
    expect(headers['content-disposition']).toBe('attachment; filename="gymtrack-donnees.zip"');
    expect(headers['cache-control']).toBe('private, no-store');
    expect([...files.keys()]).toEqual(['LISEZ-MOI.txt', ...exportFiles.map((file) => file.name), 'historique.csv']);
    expect(files.get('LISEZ-MOI.txt')).toContain('Atlas Export');
    expect(records(files, 'salle.csv')).toMatchObject([{ 'Nom': 'Atlas Export', 'État': 'Active', 'Assurance activée': 'Oui',
      'Type d’assurance': '12 mois', 'Prix de l’assurance (MAD)': '125,00', 'Assurance obligatoire': 'Oui' }]);
    expect(records(files, 'membres.csv')).toMatchObject([
      { 'Matricule': '100', 'Prénom': "'=1+1", 'Nom': 'سارة', 'Téléphone': "'+212600000001", 'État': 'Actif', 'Archivé le': '' },
      { 'Matricule': '101', 'Prénom': 'Zoé', 'État': 'Archivé', 'Archivé le': expect.stringMatching(/^\d{4}-/) },
    ]);
    expect(records(files, 'paiements.csv').toSorted((left, right) => amount(right['Montant net']) - amount(left['Montant net'])))
      .toMatchObject([
        { 'Matricule': '100', 'Montant': '250,00', 'Montant net': '250,00', 'État': 'Valide', 'Encaissé par': 'Karim Alaoui' },
        { 'Matricule': '101', 'Montant': '250,00', 'Montant net': '0,00', 'État': 'Annulé', 'Annulé par': 'Karim Alaoui', 'Motif d’annulation': 'Mauvais membre' },
      ]);
    expect(records(files, 'lignes-de-paiement.csv').toSorted((left, right) => amount(right['Montant net (MAD)']) - amount(left['Montant net (MAD)'])))
      .toMatchObject([
        { 'Ligne': '1', 'Type': 'Abonnement', 'Libellé': 'Mensuel', 'Montant (MAD)': '250,00', 'Montant net (MAD)': '250,00', 'État': 'Valide' },
        { 'Ligne': '1', 'Type': 'Abonnement', 'Libellé': 'Mensuel', 'Montant (MAD)': '250,00', 'Montant net (MAD)': '0,00', 'État': 'Annulé' },
      ]);
    expect(records(files, 'mouvements-de-caisse.csv').map((row) => [row['Matricule'], row['Mouvement'], row['Montant (MAD)'], row['Personne'], row['Origine de l’argent']]).toSorted())
      .toEqual([
        ['100', 'Argent reçu', '250,00', 'Karim Alaoui', ''],
        ['101', 'Argent rendu', '-250,00', 'Karim Alaoui', 'Caisse'],
        ['101', 'Argent reçu', '250,00', 'Karim Alaoui', ''],
      ]);
    expect(records(files, 'periodes.csv').map((period) => period['État']).toSorted()).toEqual(['Payée', 'À payer']);
    expect(records(files, 'equipe.csv').map((person) => [person['Nom'], person['Rôle'], person['Sites']]).toSorted()).toEqual([
      ['Karim Alaoui', 'Propriétaire', ''], ['Nadia', 'Gérant', 'Centre'], ['Omar', 'Caisse', ''],
    ]);
    expect(records(files, 'roles.csv')).toEqual([{ 'Rôle': 'Caisse', 'Autorisation': 'payments.collect' }]);
    expect(records(files, 'annonces.csv')).toMatchObject([{ 'Titre': 'Travaux', 'Destinataires': 'Toute l’équipe' }]);
    const [returned, ...cancellation] = records(files, 'historique.csv');
    expect(returned).toMatchObject({ 'Action': 'Argent rendu', 'Montant (MAD)': '250,00', 'Site': 'Centre' });
    expect(cancellation.toSorted((one, other) => one['Action'].localeCompare(other['Action']))).toMatchObject([
      { 'Action': 'Abonnement de nouveau non payé', 'Montant (MAD)': '', 'Site': 'Centre',
        'Détails': expect.stringContaining('Formule : Mensuel ; Prix : 250,00 MAD ; Du 2026-10-01 au 2026-10-31') },
      { 'Action': 'Paiement annulé', 'Montant (MAD)': '250,00', 'Site': 'Centre' },
    ]);

    expect(records(files, 'paiements-gymtrack.csv')).toMatchObject([
      { 'Référence': paid.valid, 'Payé le': '2026-10-02', 'Offre': 'Pro', 'Montant (MAD)': '499,00', 'Période du': '2026-10-01',
        'Nouvelle fin': '2026-11-01', 'État': 'Valide', 'Annulé le': '' },
      { 'Référence': paid.cancelled, 'Montant (MAD)': '100,50', 'État': 'Annulé', 'Annulé le': expect.stringMatching(/^\d{4}-/) },
    ]);
    expect(records(files, 'prolongations-gymtrack.csv')).toMatchObject([{ 'Offre': 'Pro', 'Jours ajoutés': '7' }]);

    const everything = [...files.values()].join('\n');
    for (const secret of [
      'Autre Salle', other.member, other.site, gym.owner, gym.manager, PASSWORD, 'Offre Voisine', otherPaid.valid, platformOnly,
      'interne',
    ]) {
      expect(everything).not.toContain(secret);
    }
    expect(await exportLines(gym)).toEqual([{ actor_auth_user_id: gym.owner, history_category: 'settings', metadata: {} }]);
    expect(await exportLines(other)).toEqual([]);
  });

  it('contains the offers of this gym only', async () => {
    const [gym, neighbour] = [await createGym(admin, 'Promotions'), await createGym(admin, 'Voisine')];
    const [percent, special] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.offers(id,organization_id,name,audience,reduction,amount_minor,percent_off,starts_on,ends_on,created_at) VALUES
      (${percent},${gym.org},'Rentrée','new','percent',NULL,20,'2026-09-01','2026-09-30','2026-08-01T10:00:00Z'),
      (${special},${gym.org},'Fidélité','renewal','price',19900,NULL,NULL,NULL,'2026-08-02T10:00:00Z')`;
    await admin`INSERT INTO app.offer_plans(organization_id,offer_id,membership_plan_id) VALUES
      (${gym.org},${percent},${gym.plan}), (${gym.org},${special},${gym.plan})`;
    expect(records((await download(gym.owner, gym.org)).files, 'promotions.csv')).toMatchObject([
      { 'Nom': 'Rentrée', 'Pour': 'Nouveaux membres', 'Formules': 'Mensuel', 'Prix spécial (MAD)': '', 'Réduction (%)': '20',
        'Premier jour': '2026-09-01', 'Dernier jour': '2026-09-30' },
      { 'Nom': 'Fidélité', 'Pour': 'Renouvellements', 'Prix spécial (MAD)': '199,00', 'Réduction (%)': '', 'Premier jour': '', 'Dernier jour': '' },
    ]);
    expect(records((await download(neighbour.owner, neighbour.org)).files, 'promotions.csv')).toEqual([]);
  });

  it('AC7 marks imported memberships with their origin', async () => {
    const gym = await createGym(admin, 'Origines');
    const importedCustomer = randomUUID();
    const importedMembership = randomUUID();
    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
      VALUES (${importedCustomer},${gym.org},${gym.site},'Salma','Importée')`;
    await admin`INSERT INTO app.memberships(
        id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,imported_from_file
      ) VALUES (${importedMembership},${gym.org},${gym.site},${importedCustomer},${gym.plan},'2026-10-01','2026-12-31',true)`;
    const { files } = await download(gym.owner, gym.org);
    const rows = records(files, 'abonnements.csv');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row['Origine']).toSorted()).toEqual([
      'GymTrack', 'GymTrack', 'Repris de votre ancien fichier',
    ]);
    expect(rows.find((row) => row['Origine'] === 'Repris de votre ancien fichier')).toMatchObject({
      'Nom complet': 'Salma Importée', 'Formule': 'Mensuel', 'État': 'Actif',
    });
  });

  it('has the same payment total as Caisse for the same day', async () => {
    const gym = await createGym(admin, 'Total');
    await collectAndCancel(gym);
    const { files } = await download(gym.owner, gym.org);
    const summary = await new FinancialReadService(harness.database).summary({ id: gym.owner }, gym.org);
    const total = records(files, 'paiements.csv').reduce((sum, payment) => sum + amount(payment['Montant net']), 0);
    expect(total).toBe(25_000);
    expect(String(total)).toBe(summary.today.netAmountMinor);
    const lines = records(files, 'lignes-de-paiement.csv').reduce((sum, line) => sum + amount(line['Montant net (MAD)']), 0);
    expect(lines).toBe(total);
  });

  it('gives both prices and the reason of a changed price, with totals that match the Caisse', async () => {
    const gym = await createGym(admin, 'Prix changé');
    const user = { id: gym.owner };
    const period = await new FinancialWriteService(harness.database)
      .period(user, gym.org, 'export-price-period', { membershipId: gym.membership, periodIndex: 0 });
    await new CashCommandService(harness.database, new ConfigService()).collect(user, gym.org, 'export-price-collect', {
      periodId: period.id, amountMinor: '25000', priceChange: { price: '300.00', reason: 'Vestiaire' },
    });

    const { files } = await download(gym.owner, gym.org);
    expect(records(files, 'paiements.csv')).toMatchObject([
      { 'Montant': '300,00', 'Montant net': '300,00', 'Prix d’origine': '250,00', 'Prix final': '300,00', 'Motif du prix': 'Vestiaire' },
    ]);
    expect(records(files, 'lignes-de-paiement.csv').map((line) => [line['Type'], line['Libellé'], line['Montant (MAD)']]))
      .toEqual([['Abonnement', 'Mensuel', '250,00'], ['Supplément', 'Supplément', '50,00']]);
    expect(records(files, 'historique.csv').map((row) => row['Action'])).toContain('Prix modifié');
    const { today } = await new FinancialReadService(harness.database).summary(user, gym.org);
    expect(today.netAmountMinor).toBe('30000');
  });

  it('names the offer of a payment, with totals that match the Caisse and the result of the offer', async () => {
    const gym = await createGym(admin, 'Offre appliquée');
    const user = { id: gym.owner };
    const [offer, membership] = [randomUUID(), randomUUID()];
    await admin`INSERT INTO app.offers(id,organization_id,name,audience,reduction,amount_minor,starts_on)
      VALUES (${offer},${gym.org},'Fidélité','renewal','amount',5000,'2026-01-01')`;
    await admin`INSERT INTO app.offer_plans(organization_id,offer_id,membership_plan_id) VALUES (${gym.org},${offer},${gym.plan})`;
    await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES (${membership},${gym.org},${gym.site},${gym.member},${gym.plan},'2030-01-01','2030-01-31')`;
    await harness.database.withIdentityWrite(gym.owner, (tx) => tx.execute(sql`INSERT INTO app.membership_periods
      (organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status,offer_id)
      VALUES (${gym.org}::uuid,${gym.site}::uuid,${gym.member}::uuid,${membership}::uuid,'2030-01-01','2030-02-01','2030-01-01',20000,'expected',${offer}::uuid)`));
    const [period] = await admin`SELECT id FROM app.membership_periods WHERE membership_id = ${membership}`;
    await new CashCommandService(harness.database, new ConfigService()).collect(user, gym.org, 'export-offer-collect', {
      periodId: period?.id, amountMinor: '20000',
    });

    const { files } = await download(gym.owner, gym.org);
    expect(records(files, 'paiements.csv')).toMatchObject([{
      'Montant': '200,00', 'Montant net': '200,00', 'Prix d’origine': '', 'Promotion': 'Fidélité', 'Prix normal': '250,00', 'Réduction': '50,00',
    }]);
    expect(records(files, 'periodes.csv').find((row) => row['Promotion'] === 'Fidélité')).toMatchObject({
      'Montant dû (MAD)': '200,00', 'Prix normal (MAD)': '250,00',
    });
    expect(records(files, 'promotions.csv')).toMatchObject([{ 'Utilisations': '1', 'Encaissé (MAD)': '200,00' }]);
    const { today } = await new FinancialReadService(harness.database).summary(user, gym.org);
    expect(today.netAmountMinor).toBe('20000');
  });

  it('AC14 gives the Caisse total of each day when a payment is cancelled on a later day', async () => {
    const gym = await createGym(admin, 'Plus tard');
    const payment = randomUUID();
    await admin.begin(async (tx) => {
      await tx`INSERT INTO app.payments(id,organization_id,customer_id,line_count,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id,backdate_reason)
        VALUES (${payment},${gym.org},${gym.member},1,35000,now() - interval '2 days',${gym.owner},${gym.site},'Saisie en retard')`;
      await tx`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor)
        VALUES (${gym.org},${payment},1,'insurance','Assurance',35000)`;
    });
    await new CashCommandService(harness.database, new ConfigService())
      .correct({ id: gym.owner }, gym.org, 'export-cancel-later-1', payment, { reason: 'Mauvais membre' });
    const [days] = await admin<{ received: string; cancelled: string }[]>`SELECT
        (payment.received_at AT TIME ZONE site.timezone)::date::text AS received, (reversal.reversed_at AT TIME ZONE site.timezone)::date::text AS cancelled
      FROM app.payments payment JOIN app.sites site ON site.id = payment.collected_site_id
      JOIN app.payment_reversals reversal ON reversal.payment_id = payment.id WHERE payment.id = ${payment}`;

    const { files } = await download(gym.owner, gym.org);
    const rows = records(files, 'paiements.csv');
    const sumOn = (column: string, day: string | undefined) => rows
      .filter((row) => day !== undefined && row[column]?.startsWith(day)).reduce((sum, row) => sum + amount(row['Montant']), 0);
    const caisseOn = (day: string | undefined) => sumOn('Reçu le', day) - sumOn('Annulé le', day);
    const { today } = await new FinancialReadService(harness.database).summary({ id: gym.owner }, gym.org);

    expect(caisseOn(days?.received)).toBe(35_000);
    expect(caisseOn(days?.cancelled)).toBe(-35_000);
    expect(today).toMatchObject({ netAmountMinor: '0', signedNetAmountMinor: '-35000' });
    expect(files.get('LISEZ-MOI.txt')).toContain('moins la somme de « Montant » avec « Annulé le » dans ces dates.');
  });

  it('AC14 links a cancelled payment and its replacement, and exports only the real movements', async () => {
    const gym = await createGym(admin, 'Correction');
    const user = { id: gym.owner };
    const cash = new CashCommandService(harness.database, new ConfigService());
    const period = await new FinancialWriteService(harness.database)
      .period(user, gym.org, 'export-period-replaced', { membershipId: gym.membership, periodIndex: 0 });
    const first = await cash.collect(user, gym.org, 'export-collect-replaced', { periodId: period.id, amountMinor: '25000' });
    if (isQuoteChanged(first)) throw new Error('Unexpected quote change');
    await cash.correct(user, gym.org, 'export-cancel-replaced', first.id, { reason: 'Mauvaise date' });
    const [terms] = await admin<{ planId: string; startDate: string; endDate: string }[]>`SELECT membership_plan_id AS "planId",
      start_date::text AS "startDate", end_date::text AS "endDate" FROM app.memberships WHERE id = ${gym.membership}`;
    const answer = await cash.replace(user, gym.org, 'export-replace-key-1', first.id, { ...terms, price: '250.00', heldMinor: '25000' });
    if (!('payment' in answer)) throw new Error('Unexpected membership change');

    const { files } = await download(gym.owner, gym.org);
    const rows = new Map(records(files, 'paiements.csv').map((row) => [row['Référence'], row]));
    expect(rows.get(first.id)).toMatchObject({ 'État': 'Annulé', 'Remplace le paiement': '', 'Remplacé par le paiement': answer.payment.id });
    expect(rows.get(answer.payment.id)).toMatchObject({ 'État': 'Valide', 'Remplace le paiement': first.id, 'Remplacé par le paiement': '' });
    expect(records(files, 'mouvements-de-caisse.csv').map((row) => [row['Paiement'], row['Montant (MAD)']])).toEqual([[first.id, '250,00']]);
    expect(records(files, 'historique.csv').map((row) => row['Action'])).toContain('Paiement corrigé');
  });

  it('AC9 exports a payment without a period with its member and every line', async () => {
    const gym = await createGym(admin, 'Assurance');
    const payment = randomUUID();
    await admin.begin(async (tx) => {
      await tx`INSERT INTO app.payments(id,organization_id,customer_id,line_count,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
        VALUES (${payment},${gym.org},${gym.member},3,14000,now(),${gym.owner},${gym.site})`;
      await tx`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor) VALUES
        (${gym.org},${payment},1,'insurance','=Assurance',10000), (${gym.org},${payment},2,'fee','Carte',5000),
        (${gym.org},${payment},3,'discount','Remise carte',-1000)`;
    });
    const { files } = await download(gym.owner, gym.org);
    expect(records(files, 'paiements.csv')).toMatchObject([{ 'Matricule': '100', 'Montant': '140,00', 'État': 'Valide' }]);
    const lines = records(files, 'lignes-de-paiement.csv');
    expect(lines.map((line) => [line['Paiement'], line['Ligne'], line['Type'], line['Libellé']])).toEqual([
      [payment, '1', 'Assurance', "'=Assurance"], [payment, '2', 'Frais', 'Carte'], [payment, '3', 'Remise', 'Remise carte'],
    ]);
    expect(lines.reduce((sum, line) => sum + amount(line['Montant net (MAD)']), 0)).toBe(14_000);
  });

  it('still works for a suspended gym', async () => {
    const gym = await createGym(admin, 'Suspendue');
    await admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${gym.org}`;
    const { files } = await download(gym.owner, gym.org);
    expect(files.get('LISEZ-MOI.txt')).not.toContain('annonces est vide');
    expect(records(files, 'salle.csv')).toMatchObject([{ 'État': 'Suspendue' }]);
    expect(records(files, 'membres.csv')).toHaveLength(2);
    expect(records(files, 'annonces.csv')).toMatchObject([{ 'Titre': 'Travaux' }]);
    expect(await exportLines(gym)).toHaveLength(1);
  });

  it('refuses everyone except the owner before the password is checked', async () => {
    const [gym, other] = [await createGym(admin, 'Refus'), await createGym(admin, 'Voisine')];
    for (const user of [gym.manager, gym.cashier, other.owner, platformOnly]) {
      await ask(user, gym.org).expect(403).expect(customerHttpErrors.forbidden);
    }
    await ask(gym.owner, gym.org, {}).expect(400).expect(customerHttpErrors.validation);
    await ask(gym.owner, gym.org, { password: PASSWORD, organizationId: other.org }).expect(400).expect(customerHttpErrors.validation);
    expect(passwordChecks).not.toHaveBeenCalled();
    const refused = await ask(gym.owner, gym.org, { password: 'mauvais' }).expect(403);
    expect(refused.body).toMatchObject({ code: 'REAUTH_REQUIRED' });
    expect(await exportLines(gym)).toEqual([]);
  });

  it('shows what the gym paid to Gymtrack to its current owner only', async () => {
    const [gym, other] = [await createGym(admin, 'Payeuse'), await createGym(admin, 'Curieuse')];
    await payGymtrack(admin, gym, 'Pro');
    const read = (user: string) => harness.database.withIdentity(user, async (tx) => {
      const payments = await tx.execute(sql`SELECT payment_id FROM private.owner_gym_subscription_payments(${gym.org}::uuid)`);
      const extensions = await tx.execute(sql`SELECT extension_id FROM private.owner_gym_subscription_extensions(${gym.org}::uuid)`);
      return [payments.length, extensions.length];
    });
    expect(await read(gym.owner)).toEqual([2, 1]);
    for (const user of [gym.manager, gym.cashier, other.owner, platformOnly]) expect(await read(user), user).toEqual([0, 0]);
    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
    expect(await read(gym.owner)).toEqual([0, 0]);
  });

  it('gives no file when the owner loses the role during the export', async () => {
    const gym = await createGym(admin, 'Départ');
    passwordChecks.mockImplementationOnce(async () => {
      await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE organization_id = ${gym.org} AND auth_user_id = ${gym.owner}`;
      return Response.json({ user: { id: gym.owner } });
    });
    await ask(gym.owner, gym.org).expect(403).expect(customerHttpErrors.forbidden);
    expect(await exportLines(gym)).toEqual([]);
  });

  it('runs one export at a time for each gym', async () => {
    const [gym, other] = [await createGym(admin, 'Occupée'), await createGym(admin, 'Libre')];
    await admin.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${gym.org}, 230821))`;
      const refused = await ask(gym.owner, gym.org).expect(409);
      expect(refused.body).toMatchObject({ code: 'GYM_EXPORT_RUNNING' });
      await download(other.owner, other.org);
    });
    await download(gym.owner, gym.org);
  });

  describe('with 10,000 members and 100,000 payments', () => {
    beforeAll(async () => {
      await seedPayments(admin, new Date(), { members: 10_000, payments: 100_000 }, undefined, true);
      await admin`ANALYZE`;
    }, 120_000);

    it('exports every line', async () => {
      const [expected] = await admin<Array<{ members: number; payments: number; net: string }>>`SELECT
        (SELECT count(*)::int FROM app.customers WHERE organization_id = ${atlas}) AS members, count(*)::int AS payments,
        sum(payment.amount_minor) FILTER (WHERE reversal.payment_id IS NULL)::text AS net
        FROM app.payments AS payment LEFT JOIN app.payment_reversals AS reversal ON reversal.payment_id = payment.id
        WHERE payment.organization_id = ${atlas}`;

      const label = 'gym export, 10000 members and 100000 payments';
      console.time(label);
      const { bytes, files } = await download(atlasOwner, atlas);
      console.timeEnd(label);
      process.stdout.write(`${label}: ${bytes.length} bytes\n`);

      const payments = records(files, 'paiements.csv');
      const lines = records(files, 'lignes-de-paiement.csv');
      expect(records(files, 'membres.csv')).toHaveLength(expected?.members ?? -1);
      expect(payments).toHaveLength(expected?.payments ?? -1);
      expect(new Set(payments.map(payment=>payment['Numéro de reçu'])).size).toBe(expected?.payments);
      expect(payments.every(payment=>/^[1-9][0-9]{2,}$/.test(payment['Numéro de reçu'] ?? ''))).toBe(true);
      expect(String(payments.reduce((sum, payment) => sum + amount(payment['Montant net']), 0))).toBe(expected?.net);
      expect(lines).toHaveLength(expected?.payments ?? -1);
      expect(String(lines.reduce((sum, line) => sum + amount(line['Montant net (MAD)']), 0))).toBe(expected?.net);
    });
  });
});
