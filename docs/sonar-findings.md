# Sonar findings remediation

The pasted findings were addressed with HTTPS-only download redirects, ignored npm lifecycle scripts for the pinned Vercel CLI, explicit string comparators, linear trailing-slash removal, fixed executable paths and an allowlist of GitLab routes/query parameters and delivery command arguments. GitLab requests reject redirects, foreign projects, traversal, unknown query parameters and arbitrary origins. Delivery Git arguments accept only full SHA revisions where revisions are expected.

The trusted process launcher uses the installed Node executable and fixed Git/Bash/SOPS locations, with a fixed child PATH and no shell evaluation. On Windows it expects Git under C:/Program Files/Git; on CI it expects Git/Bash under /usr/bin and SOPS under /usr/local/bin. This matches the delivery installation scripts. Other local installation locations require an explicit reviewed adjustment, not a PATH fallback.

## Migration manifest false positive

The issue at supabase/migrations/manifest.json identifies "auth" in the historical filename 20260930120000_auth_access_foundation.sql. Its associated value is the SHA-256 checksum of that tracked SQL file. It is not a password, token or authentication credential. verifyLocalMigrations validates the checksum against the file contents.

Resolve this individual issue as False Positive in Sonar with the following evidence:

> The JSON key is a historical migration filename. The value is its SHA-256 integrity checksum, verified against the SQL file by verifyLocalMigrations. No credential is present. Renaming an applied migration or changing this checksum would invalidate migration history.

No source-wide exclusion, secret-rule suppression, encoded-key evasion or historical migration rewrite was added. The issue identifier and an authenticated Sonar connection were not provided, so this external classification and a new quality-gate analysis were not performed here. Passing local tests does not prove the remote quality gate is green.
