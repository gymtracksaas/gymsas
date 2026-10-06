# Local Sonar review

SonarQube Cloud is a local review diagnostic, not a required GitLab CI job. Run:

```sh
pnpm sonar:pr <iid>
```

The command uses Node's native `fetch` and the documented [SonarQube Cloud Web API](https://docs.sonarsource.com/sonarqube-cloud/appendices/web-api). It does not install or invoke the Sonar CLI and does not create an analysis. It reads the configured `trackgym101/trackgym101_gymsas` project and GitLab MR.

Provide `SONARQUBE_CLI_TOKEN` and `SONARQUBE_CLI_ORG`, or the supported aliases `SONARQUBE_TOKEN` and `SONARQUBE_ORG`. Existing ignored `.config/sonar/sonarqube.env` values are supported; process environment values take precedence. The command never reads app/API `.env` files. Token presence alone does not prove authentication or analysis freshness.

Review MR/new-code issues and address relevant findings. The command fetches every page of MR-filtered issues and does not replace unavailable MR scope with project-wide issues. After fixes, verify a fresh analysis when available and record missing, stale or inaccessible analysis honestly.

## Attribution and limits

An analysis is current-head verified only when GitLab's MR API reports the current head, Sonar's documented pull-request listing reports that same commit SHA, and project analysis history contains an analysis with that exact revision. The quality gate is then queried for that matched analysis using `api/qualitygates/project_status?analysisId=...`. A local Git ref is provisional. Project history or a green gate for another analysis does not establish current MR status. If the available API cannot establish scope or revision attribution, the result is `UNVERIFIED`; any displayed issues remain explicitly MR-filtered with freshness reported separately.

The command depends on an existing analysis producer. No in-repository scanner or analysis-producing CI job is configured; check the SonarQube Cloud project for its externally managed automatic-analysis or scanner setup. A successful read-only diagnostic does not establish that future commits will be analyzed.

Application and database CI plus independent current-head approval remain required. See [CI and shipping](git-ci-shipping.md) and [validation and debugging](testing-debugging.md).
