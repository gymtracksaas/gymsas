# Organization and site metadata API

`POST/GET/PATCH /organizations` and nested `POST/GET/PATCH /organizations/:organizationId/sites` use the existing JWT identity, Drizzle schemas, and transaction-local PostgreSQL identity. There are no delete routes.

GET routes use the existing Owner/Manager RLS visibility. Writes require the live `private.platform_admins` eligibility check and the Admin metadata migration's narrow RLS policies. A regular Owner or Manager cannot create a new organization or change metadata. The first Platform Admin bootstrap is a separate operational step; these routes do not grant that role.

The new migration is forward-only and must pass fresh/upgrade PostgreSQL checks before the protected DEV migration job is run. Unit and HTTP tests do not prove hosted RLS behavior.
