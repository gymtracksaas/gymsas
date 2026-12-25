import { sql, type SQL } from 'drizzle-orm';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { queryRecord } from '../customer-domain/validation/query.js';
import { enumValue, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';

const audienceKinds = ['everyone', 'sites', 'roles', 'people'] as const;
const maximumTargets = 100;

type AnnouncementAudience = { kind: (typeof audienceKinds)[number]; ids: string[] };

type AudienceTargets = { kind: SQL; siteIds: SQL; roleIds: SQL; staffMembershipIds: SQL };

function chosenAudience(kind: unknown, ids: unknown): AnnouncementAudience {
  const chosenKind = enumValue(audienceKinds)(kind);
  if (chosenKind === 'everyone') {
    if (ids !== undefined) invalidRequest();
    return { kind: chosenKind, ids: [] };
  }
  if (!Array.isArray(ids) || !ids.length || ids.length > maximumTargets) invalidRequest();
  const chosen = ids.map(uuid).sort((left, right) => {
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
  if (new Set(chosen).size !== chosen.length) invalidRequest();
  return { kind: chosenKind, ids: chosen };
}

export function publicationAudience(input: Record<string, unknown>): AnnouncementAudience {
  if (input.audience === undefined) {
    return input.siteIds == null ? chosenAudience('everyone', undefined) : chosenAudience('sites', input.siteIds);
  }
  if (input.siteIds !== undefined) invalidRequest();
  const audience = bodyRecord(input.audience, ['kind', 'ids']);
  return chosenAudience(audience.kind, audience.ids);
}

export function recipientsAudience(query: URLSearchParams): AnnouncementAudience {
  const { kind, ids } = queryRecord(query, ['kind', 'ids']);
  return chosenAudience(kind, ids?.split(','));
}

export function storedAudience(announcement: 'a' | 'announcements'): AudienceTargets {
  const a = sql.raw(announcement);
  const targets = (table: string, column: string) => sql`
    SELECT target.${sql.raw(column)} FROM app.${sql.raw(table)} AS target
    WHERE target.organization_id = ${a}.organization_id AND target.announcement_id = ${a}.id`;
  return {
    kind: sql`COALESCE(${a}.audience_kind, CASE WHEN ${a}.targeted THEN 'sites' ELSE 'everyone' END)`,
    siteIds: targets('announcement_sites', 'site_id'),
    roleIds: targets('announcement_roles', 'role_id'),
    staffMembershipIds: targets('announcement_people', 'staff_membership_id'),
  };
}

const stored = storedAudience('announcements');

function chosenTargets({ kind, ids }: AnnouncementAudience): AudienceTargets {
  const targets = sql`SELECT unnest(string_to_array(${ids.join(',')}::text, ',')::uuid[])`;
  return { kind: sql`${kind}::text`, siteIds: targets, roleIds: targets, staffMembershipIds: targets };
}

export function receivesAnnouncement(audience: AudienceTargets): SQL {
  return sql`CASE ${audience.kind}
    WHEN 'everyone' THEN true
    WHEN 'sites' THEN EXISTS (
      SELECT 1 FROM app.site_assignments AS sa
      WHERE sa.organization_id = m.organization_id AND sa.staff_membership_id = m.id
        AND sa.revoked_at IS NULL AND sa.site_id IN (${audience.siteIds})
    )
    WHEN 'roles' THEN m.custom_role_id IN (${audience.roleIds})
    WHEN 'people' THEN m.id IN (${audience.staffMembershipIds})
    ELSE false
  END`;
}

export function currentRecipientOf(announcement: 'a' | 'announcements'): SQL {
  return sql`m.organization_id = ${sql.raw(announcement)}.organization_id
    AND m.revoked_at IS NULL AND m.role IS DISTINCT FROM 'owner'
    AND ${receivesAnnouncement(storedAudience(announcement))}`;
}

export const audienceFields = {
  audienceKind: sql<AnnouncementAudience['kind']>`${stored.kind}`,
  targetIds: sql<string[]>`to_jsonb(CASE ${stored.kind}
    WHEN 'sites' THEN ARRAY(${stored.siteIds} ORDER BY 1)
    WHEN 'roles' THEN ARRAY(${stored.roleIds} ORDER BY 1)
    WHEN 'people' THEN ARRAY(${stored.staffMembershipIds} ORDER BY 1)
    ELSE ARRAY[]::uuid[]
  END)`,
};

export const audienceTargetNames = sql<{ id: string; name: string }[]>`COALESCE(CASE ${stored.kind}
  WHEN 'sites' THEN (
    SELECT jsonb_agg(jsonb_build_object('id', named.id, 'name', named.name) ORDER BY named.name, named.id)
    FROM app.sites AS named
    WHERE named.organization_id = announcements.organization_id AND named.id IN (${stored.siteIds})
  )
  WHEN 'roles' THEN (
    SELECT jsonb_agg(jsonb_build_object('id', named.id, 'name', named.name) ORDER BY named.name, named.id)
    FROM app.staff_roles AS named
    WHERE named.organization_id = announcements.organization_id AND named.id IN (${stored.roleIds})
  )
END, '[]'::jsonb)`;

const targetTables = { sites: 'sites', roles: 'staff_roles', people: 'staff_memberships' } as const;

function knownTargets(organizationId: string, audience: AnnouncementAudience): SQL {
  if (audience.kind === 'everyone') return sql`0`;
  return sql`(
    SELECT count(*) FROM app.${sql.raw(targetTables[audience.kind])} AS known
    WHERE known.organization_id = ${organizationId} AND known.id IN (${chosenTargets(audience).siteIds})
      ${audience.kind === 'people' ? sql`AND known.role IS DISTINCT FROM 'owner'` : sql``}
  )`;
}

export async function insertAudienceTargets(
  tx: DatabaseTransaction,
  organizationId: string,
  announcementId: string,
  { kind, ids }: AnnouncementAudience,
): Promise<void> {
  if (kind === 'everyone') return;
  const [table, column] = {
    sites: ['announcement_sites', 'site_id'],
    roles: ['announcement_roles', 'role_id'],
    people: ['announcement_people', 'staff_membership_id'],
  }[kind].map(name => sql.raw(name));
  await tx.execute(sql`INSERT INTO app.${table} (organization_id, announcement_id, ${column})
    VALUES ${sql.join(ids.map(id => sql`(${organizationId}, ${announcementId}, ${id})`), sql`, `)}`);
}

export async function measureAudience(
  tx: DatabaseTransaction,
  organizationId: string,
  audience: AnnouncementAudience,
): Promise<{ recipients: number }> {
  const [row] = await tx.execute<{ recipients: number; known: number }>(sql`
    SELECT count(*) FILTER (WHERE ${receivesAnnouncement(chosenTargets(audience))})::integer AS recipients,
      ${knownTargets(organizationId, audience)}::integer AS known
    FROM app.staff_memberships AS m
    WHERE m.organization_id = ${organizationId} AND m.revoked_at IS NULL AND m.role IS DISTINCT FROM 'owner'
  `);
  if (!row || row.known !== audience.ids.length) invalidRequest();
  return { recipients: row.recipients };
}
