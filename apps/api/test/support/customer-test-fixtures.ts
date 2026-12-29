import type postgres from 'postgres';

export const id = (value: number) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;

export const customerFixture = {
  atlas: id(1), rif: id(2), suspendedOrg: id(3), provisioningOrg: id(4),
  dualUser: id(10), atlasOwner: id(11), atlasManager: id(12), zeroSiteManager: id(13),
  platformOnly: id(14), revokedManager: id(15), suspendedOwner: id(16), provisioningOwner: id(17),
  atlasOne: id(20), atlasTwo: id(21), rifOnly: id(22), suspendedSite: id(23),
} as const;

export type CustomerPostgresAdmin = ReturnType<typeof postgres>;

/** Stable GYM-39 fixture set shared by the database security and Member HTTP suites. */
export async function seedCustomerScopeFixture(admin: CustomerPostgresAdmin): Promise<void> {
  const {
    atlas, rif, suspendedOrg, provisioningOrg, dualUser, atlasOwner, atlasManager,
    zeroSiteManager, platformOnly, revokedManager, suspendedOwner, provisioningOwner,
    atlasOne, atlasTwo, rifOnly, suspendedSite,
  } = customerFixture;

  for (const user of [dualUser, atlasOwner, atlasManager, zeroSiteManager, platformOnly,
    revokedManager, suspendedOwner, provisioningOwner]) {
    await admin`INSERT INTO auth.users VALUES (${user})`;
  }
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES
    (${atlas},'Atlas','atlas-scope','active'),
    (${rif},'Rif','rif-scope','active'),
    (${suspendedOrg},'Suspended','suspended-scope','suspended'),
    (${provisioningOrg},'Provisioning','provisioning-scope','provisioning')`;
  const [checklistTable] = await admin<{ name: string | null }[]>`
    SELECT to_regclass('app.organization_setup_checklists')::text AS name`;
  if (checklistTable?.name) {
    await admin`INSERT INTO app.organization_setup_checklists(organization_id, hidden) VALUES
      (${atlas}, true),
      (${rif}, true),
      (${suspendedOrg}, true),
      (${provisioningOrg}, true)`;
  }
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES
    (${atlasOne},${atlas},'Atlas One'),
    (${atlasTwo},${atlas},'Atlas Two'),
    (${rifOnly},${rif},'Rif Only'),
    (${suspendedSite},${suspendedOrg},'Suspended Site')`;
  // dualUser is a manager in Atlas (site atlasOne) and a manager in Rif.
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,revoked_at) VALUES
    (${id(30)},${atlas},${dualUser},'manager',NULL),
    (${id(31)},${rif},${dualUser},'manager',NULL),
    (${id(32)},${atlas},${atlasOwner},'owner',NULL),
    (${id(33)},${atlas},${atlasManager},'manager',NULL),
    (${id(34)},${atlas},${zeroSiteManager},'manager',NULL),
    (${id(35)},${atlas},${revokedManager},'manager','2020-01-01T00:00:00Z'),
    (${id(36)},${suspendedOrg},${suspendedOwner},'owner',NULL),
    (${id(37)},${provisioningOrg},${provisioningOwner},'owner',NULL)`;
  await admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES
    (${id(40)},${atlas},${id(30)},${atlasOne}),
    (${id(41)},${rif},${id(31)},${rifOnly}),
    (${id(42)},${atlas},${id(33)},${atlasOne})`;
  // Platform admin capability with no owner/manager staff membership anywhere.
  await admin`INSERT INTO private.platform_admins(auth_user_id) VALUES (${platformOnly})`;

  await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,status) VALUES
    (${id(50)},${atlas},${atlasOne},'Atlas','One','+212600000001','active'),
    (${id(51)},${atlas},${atlasTwo},'Atlas','Two','+212600000002','active'),
    (${id(52)},${rif},${rifOnly},'Rif','Only','+212600000003','active'),
    (${id(54)},${atlas},${atlasTwo},'Atlas','Inactive','+212600000004','inactive'),
    (${id(53)},${suspendedOrg},${suspendedSite},'Suspended','Member',NULL,'inactive')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${id(60)},${atlas},'Atlas Monthly',1,250),
    (${id(61)},${rif},'Rif Monthly',1,250),
    (${id(62)},${suspendedOrg},'Suspended Monthly',1,250)`;
  await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES
    (${id(70)},${atlas},${atlasOne},${id(50)},${id(60)},'2026-10-01','2026-11-01'),
    (${id(71)},${atlas},${atlasTwo},${id(51)},${id(60)},'2026-10-01','2026-11-01'),
    (${id(72)},${rif},${rifOnly},${id(52)},${id(61)},'2026-10-01','2026-11-01'),
    (${id(73)},${suspendedOrg},${suspendedSite},${id(53)},${id(62)},'2026-10-01','2026-11-01')`;
}
