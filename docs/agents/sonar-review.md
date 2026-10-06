# Local Sonar review

SonarQube Cloud is a local review diagnostic, not a required GitLab CI job. Run:

```sh
pnpm sonar:pr <iid>
```

The command uses Node's native `fetch` and the documented [SonarQube Cloud Web API](https://docs.sonarsource.com/sonarqube-cloud/appendices/web-api). It does not install or invoke the Sonar CLI and does not create an analysis. It reads the configured `trackgym101/trackgym101_gymsas` project and GitLab MR.

Provide `SONARQUBE_CLI_TOKEN` and `SONARQUBE_CLI_ORG`, or the supported aliases `SONARQUBE_TOKEN` and `SONARQUBE_ORG`. Existing ignored `.config/sonar/sonarqube.env` values are supported; process environment values take precedence. The command never reads app/API `.env` files. Token presence alone does not prove authentication or analysis freshness.

Review MR/new-code issues and address relevant findings. The command fetches every page of MR-filtered issues and does not replace unavailable MR scope with project-wide issues. After fixes, verify a fresh analysis when available and record missing, stale or inaccessible analysis honestly.

## Attribution and limits

The diagnostic verifies the open MR and target project through GitLab's current MR API, then selects the SonarQube Cloud pull-request record for the configured project and requested MR. It reports a definitive current-head gate only when that scoped record contains a revision matching GitLab's authoritative current head; the gate comes from that same MR record. Matching SHA values, request parameters, or a gate from a same-SHA project analysis alone do not establish attribution. A local Git ref is provisional. If the current remote MR, intended Sonar project/MR scope, revision, or MR-record gate cannot be established, the gate is `UNVERIFIED`; any available issues remain explicitly MR-filtered, with freshness reported separately. The diagnostic does not substitute project-wide findings or gates.

The command depends on an existing analysis producer. No in-repository scanner or analysis-producing CI job is configured, and the producer has not been confirmed. The project owner must verify whether SonarQube Cloud automatic analysis or another external producer is active. A successful read-only diagnostic does not establish that future commits will be analyzed.

Application and database CI plus independent current-head approval remain required. See [CI and shipping](git-ci-shipping.md) and [validation and debugging](testing-debugging.md).
