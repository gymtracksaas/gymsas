# Owner site management API

All routes require a verified Supabase bearer token and the `X-Organization-Id`
header. A live Owner membership authorizes requests in that organization.
Responses use `Cache-Control: private, no-store`.

| Method | Path | Success |
|---|---|---|
| GET | `/sites` | 200 with `{ items, siteLimit }`, ordered by name then ID |
| POST | `/sites` | 201 with the created site |
| PATCH | `/sites/{siteId}` | 200 with the updated site |

Each site contains `id`, `organizationId`, `name` and `timezone`. The write body
accepts a required `name` up to 150 characters and an optional named IANA
`timezone` up to 50 characters. An omitted timezone uses the organization's
default on creation and the current site's timezone on edit. The GET route
accepts no query parameters.

Errors use the customer-domain format. Invalid requests return 400, missing
authentication returns 401, missing Owner access returns 403, and an edit of
an ID outside the selected organization returns 404. An inactive organization
returns `409 ORGANIZATION_NOT_ACTIVE` on writes. A create at the quota returns
`409 SITE_LIMIT_REACHED`. An Owner can still edit any site in their organization
at or above the quota. The Platform Admin site API has a separate entitlement.

The runtime role keeps existing table policies and grants. The private
`owner_save_site` procedure authorizes its own write, serializes the site count
and insert using the organization mutex shared with Admin provisioning, and
records the change in the site audit trail in the same transaction.
