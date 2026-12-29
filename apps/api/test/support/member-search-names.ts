import type { CustomerPostgresAdmin } from './customer-test-fixtures.js';

export type MemberSearchName = {
  firstName: string;
  lastName: string;
  exact: readonly string[];
  variant: readonly string[];
  absent: readonly string[];
};

export const memberSearchNames: readonly MemberSearchName[] = [
  {
    firstName: 'Youssef', lastName: 'Alami',
    exact: ['alami youssef', 'YOUSSEF ALAMI', 'youssef   alami', 'Youssef', 'Alami'],
    variant: ['Yousef Alami', 'Youssouf', 'Youcef', 'Yusef', 'Yusuf Alami', 'alami yousif', 'youssefalami'],
    absent: ['Youssra', 'Youssef Alaoui', 'ssef', 'Youssef El Alami'],
  },
  {
    firstName: 'Mohamed', lastName: 'Tazi',
    exact: ['mohamed', 'Tazi Mohamed', 'MOHAMED TAZI'],
    variant: ['Mohammed', 'Mohammad Tazi', 'Mouhamed', 'Mouhammad', 'Muhammad', 'tazi muhammed'],
    absent: ['Ahmed', 'Mhamed', 'hamed'],
  },
  {
    firstName: 'Fatima-Zahra', lastName: 'Bennani',
    exact: ['fatima zahra', 'Fatima-Zahra Bennani', 'FATIMA\u2013ZAHRA', 'bennani fatima zahra'],
    variant: ['fatimazahra', 'Fatimazahra Benani', 'Benani'],
    absent: ['Fatma Zahra', 'Zahra', 'Fatma'],
  },
  {
    firstName: 'Fatma', lastName: 'Idrissi',
    exact: ['fatma', 'idrissi fatma'],
    variant: ['Idrisi', 'Fattma Idrissi'],
    absent: ['Fatima', 'Fatima Idrissi', 'Idrissi Fatima'],
  },
  {
    firstName: 'Amina', lastName: 'Cherkaoui',
    exact: ['amina', 'Cherkaoui Amina'],
    variant: ['Ammina Cherkaoui', 'aminacherkaoui'],
    absent: ['Amine', 'Amine Cherkaoui', 'Cherkaoui Amine'],
  },
  {
    firstName: 'Amine', lastName: 'Berrada',
    exact: ['AMINE', 'berrada amine'],
    variant: ['Berada', 'Amine Berada'],
    absent: ['Amina', 'Amina Berrada', 'Berrada Amina'],
  },
  {
    firstName: 'Ibrahim', lastName: 'El Lahbabi',
    exact: ['ibrahim el lahbabi', 'El Lahbabi'],
    variant: ['Ellahbabi Ibrahim', 'Elahbabi', 'Ibrahim Ellahbabi'],
    absent: ['Brahim', 'Brahim El Lahbabi', 'Lahbabi'],
  },
  {
    firstName: 'Brahim', lastName: 'Naciri',
    exact: ['brahim', 'naciri brahim'],
    variant: ['Nacciri', 'Brahim Nacciri'],
    absent: ['Ibrahim', 'Ibrahim Naciri', 'Naciri Ibrahim'],
  },
  {
    firstName: 'Karim', lastName: 'Alaoui',
    exact: ['karim alaoui', 'ALAOUI KARIM'],
    variant: ['Kariim', 'karimalaoui', 'Karima'],
    absent: ['Karima Alaoui', 'Alaoui Karima'],
  },
  {
    firstName: 'Karima', lastName: 'Alaoui',
    exact: ['karima', 'alaoui karima', 'karim'],
    variant: ['Karrima', 'Karrima Alaoui'],
    absent: ['Karim Alaoui', 'Karima Alami'],
  },
  {
    firstName: 'Nour Eddine', lastName: 'Sa\u00efdi',
    exact: ['nour eddine', 'Saidi Nour Eddine', 'SA\u00cfDI'],
    variant: ['Noureddine', 'Nouredine Saidi', 'Nour Edine'],
    absent: ['Nourdine', 'Eddine'],
  },
  {
    firstName: 'Zineb', lastName: 'El Alami',
    exact: ['el alami', 'El-Alami Zineb', 'zineb el alami'],
    variant: ['Elalami', 'Zaineb', 'Zaynab El Alami', 'Zainab', 'Zeinab', 'Zeineb Elalami'],
    absent: ['Alami', 'Al Alami', 'Zina'],
  },
  {
    firstName: 'Hassan', lastName: 'Elidrissi',
    exact: ['hassan', 'elidrissi hassan'],
    variant: ['El Idrissi', 'Hasan', 'Hasan El Idrisi'],
    absent: ['Hassani', 'Houssine', 'Idrissi'],
  },
  {
    firstName: 'Hussein', lastName: 'Benali',
    exact: ['hussein', 'benali hussein'],
    variant: ['Husein', 'Hussain', 'Hossein', 'Houssine', 'Houcine', 'Houssaine', 'Housseine', 'Houssein Ben Ali'],
    absent: ['Hassan', 'Hasna'],
  },
  {
    firstName: 'Yassine', lastName: 'Ben Omar',
    exact: ['yassine', 'Yassine Ben-Omar', 'ben omar', 'yassin'],
    variant: ['Yacine', 'Yasin', 'Benomar Yassin'],
    absent: ['Omar', 'Yasmine', 'Yassir'],
  },
  {
    firstName: 'Khadija', lastName: 'Bent Ahmed',
    exact: ['bent ahmed khadija', 'KHADIJA BENT AHMED'],
    variant: ['Bentahmed', 'Khadija Bentahmed', 'Khaddija'],
    absent: ['Ahmed', 'Khadidja', 'Benahmed'],
  },
  {
    firstName: 'Soufiane', lastName: 'A\u00eft Taleb',
    exact: ['ait taleb', 'A\u00cfT TALEB', 'soufiane', 'Soufiane Ait-Taleb'],
    variant: ['Sofiane', 'Sofian', 'Soufyane', 'Aittaleb Soufian'],
    absent: ['Taleb', 'Soukaina', 'Safiane'],
  },
  {
    firstName: 'Abderrahmane', lastName: 'Zerouali',
    exact: ['abderrahmane', 'zerouali abderrahmane'],
    variant: ['Abdelrahman', 'Abdelrahmane Zerouali', 'Abderahmane', 'zerouali abderahman', 'Abdel Rahman', 'Abd El-Rahman Zerouali', 'Abder Rahmane'],
    absent: ['Abderrahim', 'Rahmane'],
  },
  {
    firstName: 'Zo\u00e9', lastName: 'Lef\u00e8vre',
    exact: ['zoe lefevre', 'LEF\u00c8VRE ZO\u00c9', 'Zoe\u0301'],
    variant: ['Leffevre', 'Zoe Lefevvre'],
    absent: ['Zoa', 'fevre'],
  },
  {
    firstName: 'Fran\u00e7ois', lastName: 'Lec\u0153ur',
    exact: ['FRAN\u00c7OIS', 'lecoeur', 'LEC\u0152UR FRANCOIS'],
    variant: ['Leccoeur', 'Francois Leccoeur'],
    absent: ['Lecour', 'Fran\u00e7oise'],
  },
  {
    firstName: 'Awa', lastName: 'N\u2019Diaye',
    exact: ["n'diaye", 'Ndiaye Awa', 'N`Diaye', 'N\u02bcDIAYE', 'awa n\u2018diaye', 'N\u00b4Diaye'],
    variant: ['N Diaye', 'Awwa Ndiaye'],
    absent: ['Diaye', 'Diaye Awa'],
  },
  {
    firstName: 'Sara  Lina', lastName: 'Ben\u00a0Youssef',
    exact: ['sara lina', 'ben youssef sara lina', 'Sara\u202fLina Ben Youssef'],
    variant: ['Saralina', 'Benyoussef', 'Ben Youcef'],
    absent: ['Lina', 'Youssef'],
  },
  {
    firstName: 'محمد', lastName: 'العلوي',
    exact: ['محمد', 'العلوي محمد', '\u200fمحمد\u200f', '\u2067العلوي\u2069 محمد', 'م\u064fح\u064eم\u0651\u064eد'],
    variant: ['محمدالعلوي'],
    absent: ['أحمد', 'علوي', 'Mohamed'],
  },
  {
    firstName: 'ف\u064eاط\u0650م\u064eة', lastName: 'الز\u0651\u064eه\u0652ر\u064eاء',
    exact: ['فاطمة الزهراء', 'الزهراء فاطمة', 'فاط\u0640\u0640مة'],
    variant: ['فاطمةالزهراء'],
    absent: ['فطيمة', 'الزهرة', 'Fatima'],
  },
  {
    firstName: 'Promo%', lastName: 'Cent',
    exact: ['promo%', 'cent promo%'],
    variant: ['Prommo%'],
    absent: ['%', '%promo', 'promo_', 'pro%cent'],
  },
  {
    firstName: 'Test_Caisse', lastName: 'Un',
    exact: ['test_', 'un test_caisse'],
    variant: ['Tesst_Caisse'],
    absent: ['_', 'testxcaisse', 'test%'],
  },
  {
    firstName: 'Oh!', lastName: 'Daoud',
    exact: ['oh!', 'daoud oh!', 'OH! DAOUD'],
    variant: ['oh!daoud'],
    absent: ['!', 'oh daoud'],
  },
  {
    firstName: 'Rida\\Ali', lastName: 'Slaoui',
    exact: ['rida\\ali', 'slaoui rida\\'],
    variant: ['Ridda\\Ali'],
    absent: ['\\', 'ridaali', 'rida ali'],
  },
  {
    firstName: 'Md. Reda', lastName: 'El-Mansouri',
    exact: ['md reda', 'MD.REDA', 'el mansouri md reda'],
    variant: ['Elmansouri', 'mdreda'],
    absent: ['Reda', 'Mansouri'],
  },
  {
    firstName: 'Imane', lastName: 'Al Amrani',
    exact: ['al amrani', 'Al\u2011Amrani Imane'],
    variant: ['Alamrani Imane', 'Immane'],
    absent: ['El Amrani', 'Amrani', 'Imad'],
  },
];

const seededFirstNames = [
  'Youssef', 'Mohamed', 'Fatima-Zahra', 'Karim', 'Amina', 'Hassan', 'Zineb', 'Yassine', 'Soufiane', 'Salma', 'Omar', 'Imane',
].join('|');
const seededLastNames = [
  'Alami', 'El Idrissi', 'Bennani', 'Tazi', 'Berrada', 'A\u00eft Lahcen', 'Cherkaoui', 'Fassi', 'Naciri', 'Alaoui', 'Benali', 'Saidi', 'Slaoui',
].join('|');

export async function seedSearchMembers(
  admin: CustomerPostgresAdmin,
  { organizationId, siteId, members }: { organizationId: string; siteId: string; members: number },
): Promise<void> {
  await admin.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = 'replica'`;
    await tx`INSERT INTO app.customers
      (organization_id, site_id, full_name, first_name, last_name, phone, status, member_code, created_at)
      SELECT ${organizationId}::uuid, ${siteId}::uuid,
        split_part(${seededFirstNames}::text, '|', 1 + n % 12) || ' ' || split_part(${seededLastNames}::text, '|', 1 + n % 13),
        split_part(${seededFirstNames}::text, '|', 1 + n % 12),
        split_part(${seededLastNames}::text, '|', 1 + n % 13),
        '+2126' || lpad(n::text, 8, '0'), 'active',
        n + (SELECT coalesce(max(member_code), 99) FROM app.customers WHERE organization_id = ${organizationId}::uuid),
        '2026-01-01T00:00:00Z'::timestamptz + n * interval '1 minute'
      FROM generate_series(1, ${members}::int) AS n`;
  });
}
