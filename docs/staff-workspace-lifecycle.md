# GYM-59 — Staff workspace lifecycle and site context

Status: **implementation documentation; shared DEV/browser acceptance NOT asserted.**

Reviewed application baseline: `develop` commit
`02ce38bfc885f32e5f8e72e4c3f072d10f7e8ead` (8 October 2026).
This is the starting point, **not** the SHA of an uncommitted feature branch.

## Scope and authorities

This ticket changes **web presentation and navigation**, not the NestJS
customer-domain permission model, JWT verification, PostgreSQL grants/RLS,
site activation, staff assignments or payment/renewal behavior.

The staff-context endpoint remains `GET /v1/me/context`. Site objects in its
public payload contain `id`, `name`, and `timezone`. They do **not** contain
`isActive`; absence of that property supplies no site activation information.
The web layer must not invent site status or site activation controls.

`apps/web/src/lib/api/me-context.ts` normalizes the response. A valid empty
`sites: []` is accepted, but a malformed organization, site, site array, role,
status, site timezone or capability is a contract failure (`unavailable`), not a
claim about revoked access or empty business data. Site timezones must be
nonempty, whitespace-clean named IANA timezone identifiers accepted by
`Intl.DateTimeFormat` (including `UTC`); raw numeric offsets are rejected.
This is a syntax validation rule and not a site activation indicator.

## Three distinct concepts

1. **Workspace access** is decided from authenticated, verified staff context
   and validated organization selection.
2. **Operational site choices** are the context API's current site list. It may
   intentionally be empty for a suspended Manager or provisioning staff.
3. **Business reads and mutations** are authorized independently by the NestJS
   customer-domain API and PostgreSQL RLS. A suspended Manager's empty context
   list says nothing about the existence or accessibility of historical rows;
   only domain API results can establish readable scope.

## Presentation matrix (not an authorization grant)

| Verified selected state | Workspace | Operational site choice | Site-scoped write UI | Plan write UI |
| --- | --- | --- | --- | --- |
| Active Owner with sites | Operational | Context-returned sites | Applicable only in actual scope | Yes |
| Active Owner, no sites | Setup needed | Empty | No | Yes |
| Active Manager, assigned | Operational | Returned assigned sites only | Applicable only in assigned scope | No |
| Active Manager, unassigned | No-site scope within workspace | Empty | No | No; future org-level Plan reads remain reachable |
| Suspended Owner | Read-only | Not writable; API-returned sites are read context | No | No |
| Suspended Manager | Read-only, historical records unknown | Empty operational list is not revocation evidence | No | No |
| Provisioning Owner/Manager | Awaiting activation | Preserve context omission | No | No |

The shared pure presenter is
`apps/web/src/lib/ui/staff-workspace-state.ts`. Its booleans indicate whether
the UI *may offer* controls, not permission to perform requests. Re-authorize
all domain requests on the server using verified identity, current membership,
organization lifecycle, assigned site and RLS. Managers may read organization
Plans when authorized but can never mutate Plans.

## Routing, recovery and caching

- `/start` keeps pending-invitation priority. Admin-only users follow `/admin`;
  dual-capability users retain the Admin/staff chooser.
- `/dashboard` validates the selected organization against freshly resolved
  authenticated context. Missing selection with multiple organizations goes to
  `/select-organization`. No query parameter grants any authority.
- `/no-sites` revalidates the actual selected organization and is truthful only
  for an **active Manager with zero assigned operational sites**. It does not
  claim that other organizations are unassigned. Owners, suspended/provisioning
  staff and Managers with restored assignments return to their validated
  workspace/chooser. Avoid `/dashboard`↔`/no-sites` loops.
- `/no-access` means valid verified context with no staff membership, not an
  API outage. Expired/invalid identities go to sign-in; malformed context,
  service failures and 5xx show unavailable/retry. Platform Admin alone does
  not grant customer-business access.
- Recompute from each fresh request and keep personalized transport private,
  `no-store`. Request-scoped authentication memoization is allowed, but
  cross-request user/organization caching is not. Logout, account switching
  and late responses must not reveal a previous identity's data.
- Never link to Members/Plans/Memberships web routes before those routes exist.

## Acceptance evidence required beyond local tests

Record in GYM-59's reviewed MR and Linear issue:

- Exact feature web SHA, deployed web SHA and API SHA, environment and UTC time.
- [Focused local checks](agents/testing-debugging.md#focused-checks) for changed
  web/API context behavior, relevant lint/types, `git diff --check`, and complete
  current-head CI results (including failures/skips). Full local suites are not
  default acceptance prerequisites; browser/DEV evidence below remains required.
- Browser verification with **synthetic shared DEV identities**: post-login,
  direct `/dashboard` and `/no-sites`, hard refresh, multi-organization switching,
  active/suspended/provisioning Owner and Manager, assigned/zero-site Manager,
  keyboard accessibility, mobile layout and no stale previous-account data.
- A real `GET /v1/me/context` result (non-secret role/lifecycle/site facts)
  cross-checked against displayed workspace state. Fixture-only tests cannot
  prove hosted acceptance or historical Member/Plan/Membership API reads.
- Re-check context after active→suspended→active changes, assignment
  revocation/restoration, and staff membership revocation without relying on a
  cached authorization decision. Do not alter real customer or golden fixtures.

If shared DEV is unreachable, record **implementation ready; hosted acceptance
blocked**, and do not close GYM-59. No merge, deployment or PROD release is
implied merely by local verification.

Related: [GYM-59](https://linear.app/egawilldoit/issue/GYM-59/fix-staff-workspace-access-site-context-and-read-only-lifecycle-states),
[GYM-38](https://linear.app/egawilldoit/issue/GYM-38/members-v1-build-web-experience-on-the-agreed-member-apis).
