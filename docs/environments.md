# Environment navigation

The machine-readable [app target registry](environments.json) and config repository [targets](https://gitlab.com/trackgym101/gymsas-config/-/blob/main/targets.json) own environment mappings. The config [environment guide](https://gitlab.com/trackgym101/gymsas-config/-/blob/main/docs/ENVIRONMENTS.md) records dated verification context. DEV is shared by local development, previews and acceptance; PROD is a distinct target. Never infer a live credential's target from a name alone.

“Target identity verified” means a project mapping was observed; it does not prove the API restricted runtime credential works, current SQL is applied, delivery flags are on or a deployment passed smoke. Recheck both repositories and live target evidence before a write or release. Do not copy target IDs or rotating SHAs into this navigation page.

For schema changes use [migrations](database-migrations.md). For encrypted variables, branch targets, delivery modes, exact-SHA release and recovery use [delivery](simple-delivery.md). Old status reports are [historical](archive/README.md).

Local application endpoints are web `http://localhost:3000` and API `http://localhost:3001`. Use the DEV API URL and publishable Auth key from the approved config process; configure the DEV Auth redirect `http://localhost:3000/auth/callback` and API CORS origin `http://localhost:3000`. The API connects to shared DEV PostgreSQL with `gymtrack_runtime`; local PostgreSQL is only for disposable automated acceptance.
