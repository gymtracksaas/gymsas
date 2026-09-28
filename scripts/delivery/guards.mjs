export function assertCurrentMain({ branchName, commitSha, mainSha }) {
  if (branchName !== 'main') {
    throw new Error('Shared DEV delivery is permitted only from main.');
  }

  if (!/^[0-9a-f]{40}$/i.test(commitSha ?? '') || !/^[0-9a-f]{40}$/i.test(mainSha ?? '')) {
    throw new Error('Delivery requires full commit SHAs for the pipeline and current main.');
  }

  if (commitSha !== mainSha) {
    throw new Error('Refusing stale delivery: pipeline SHA is not the current origin/main SHA.');
  }

  return { commitSha, mainSha };
}

export function assertDeliveryLatch({ priorDeliveryStatus }) {
  if (priorDeliveryStatus !== 'success') {
    throw new Error('DEV delivery latch is closed; an explicit recovery must succeed before the next delivery.');
  }
}

export function assertReleaseAgreement(manifest, { appSha, configSha, target, migrations }) {
  if (manifest?.appSha !== appSha || manifest?.configSha !== configSha) {
    throw new Error('Release manifest does not pin the exact requested application and config SHAs.');
  }

  if (manifest?.target !== target || !Array.isArray(manifest?.migrations)) {
    throw new Error('Release manifest must name the exact target and migration list.');
  }

  if (
    manifest.migrations.some((name, index) =>
      !/^\d{14}_[a-z0-9_]+\.sql$/.test(name) || (index > 0 && manifest.migrations[index - 1] >= name),
    ) || new Set(manifest.migrations).size !== manifest.migrations.length
  ) {
    throw new Error('Release migrations must be unique, ordered SQL migration filenames.');
  }

  if (migrations && JSON.stringify(manifest.migrations) !== JSON.stringify(migrations)) {
    throw new Error('Release migration list does not match the approved migration range.');
  }

  if (!Array.isArray(manifest?.agreements) || manifest.agreements.length !== 3) {
    throw new Error('Exactly three recorded developer agreements are required.');
  }

  const developerIds = new Set();
  for (const agreement of manifest.agreements) {
    if (!agreement.developerId || developerIds.has(agreement.developerId)) {
      throw new Error('Release agreements must identify three distinct developers.');
    }
    if (
      agreement.appSha !== appSha ||
      agreement.configSha !== configSha ||
      typeof agreement.recordedAtUtc !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(agreement.recordedAtUtc) ||
      Number.isNaN(Date.parse(agreement.recordedAtUtc))
    ) {
      throw new Error('Every release agreement must record the same app/config SHAs and a UTC time.');
    }
    developerIds.add(agreement.developerId);
  }

  return true;
}
