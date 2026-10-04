# Gymtrack domain and context contract

This is the shared vocabulary for Wave 1 implementation. Wave 0 defines the contract only; it creates no identity, tenant, or business tables.

## Domain terms

- **Organization** is the tenant and owner of its sites. Every future tenant-owned record is scoped by the canonical `organization_id`.
- **Site** is a physical location owned by exactly one organization.
- **Auth User** is a Supabase authentication identity. It is not a Gymtrack Member and has no business access merely because it can sign in.
- **Platform Admin** has a separate platform capability. It may coexist with staff membership, but it does not bypass ordinary tenant authorization.
- **Owner** and **Manager** are staff roles held through an organization staff membership. A manager sees only explicitly assigned sites.
- **Staff membership** connects an Auth User to an Organization and carries the Owner or Manager role. A revoked membership confers no access, even while an auth token remains valid.
- **Site assignment** connects a staff membership to a site in the same organization. It is not a tenant boundary by itself.
- **Member** is a future gym customer concept. It is not an Auth User, staff role, or Wave 0/1 table.

## Customer business foundation

The forward migration `20261004120849` prepares `app.customers`, `app.membership_plans` and `app.memberships` outside Wave 0/1. A customer belongs to one organization/site; a plan belongs to one organization; a customer membership references a customer at the same site and a plan in the same organization. It never replaces a staff membership or creates a Supabase Auth account.

Owners may read, create and update these records in their organization. Managers may read/create/update customers and memberships only at unrevoked assigned sites, and read organization plans without modifying them. Revoked staff have no access. Organization suspension preserves these reads but forbids all writes; writes require active status. Platform Admin has no additional customer-business access. Physical deletion is not granted. See [customer foundation review](docs/customer-business-foundation.md) for SQL, constraints and validation evidence.

## Wave 1 context and no-access behavior

`GET /v1/me/context` will be a rendering summary, never a reusable authorization token. The API must verify identity and resolve current access from server-side relationships on each protected request; client-supplied role flags or organization/site IDs are requested targets, not proof of permission.

- Missing or invalid identity returns `401`.
- A valid identity without staff memberships receives `200`, `organizations: []`, and its platform-admin flag if applicable. The UI shows a clear no-access state; it does not infer a tenant from Auth metadata.
- Include active memberships and only the current user's limited suspended memberships. Omit revoked memberships and unrelated organizations.
- An active owner sees permitted organization sites. An active manager sees assigned active sites only. A manager with no assignments gets an explicit no-sites state and no site data.
- A suspended owner has limited organization/site read access; staff mutations are denied. Suspended managers receive no site list. Revoked memberships remain denied.
- For multiple organizations or sites, require an explicit selection and validate any persisted selection against freshly resolved context. Preselect only when there is exactly one permitted organization and site. Platform-admin access remains a separate route/context.
- Context is private/no-store. Personalized browser caches are keyed by identity and selected organization/site and cleared on logout, account change, or access removal. Ignore late responses from an old context.

These are future API/UI semantics from the [Wave 1 implementation spec](https://app.notion.com/p/3e86fb0cea4b81e89691ea496f578ed3), not claims about existing code.

## Synthetic test world

Use only synthetic data. **Atlas** and **Rif** are distinct fictional organizations for cross-tenant checks. Scenarios should include separate owners, a manager assigned to one site, a manager with zero sites, one identity with more than one organization, a suspended organization, and a revoked membership. Tests must assert that Atlas memberships cannot read or mutate Rif resources and vice versa.

Developers may author fixtures, but shared DEV has one schema and one Auth/provider configuration. Namespace fixture records by an assigned developer/run marker when the schema exists, and clean up only records owned by that marker. Keep golden-journey fixtures stable and reserve their changes for coordinated review. There is no per-developer database; coordinate destructive acceptance scenarios during an announced DEV window. Do not import DEV records or Auth users to PROD.

Do not decide member/payment behavior, membership date arithmetic, billing periods, or future customer identity rules here.
