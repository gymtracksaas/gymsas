import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
export function assertWriteContext(target, env=process.env) {
  if (target === 'dev' && !env.CI && !env.CI_JOB_NAME && !env.CI_PIPELINE_SOURCE && env.GYMTRACK_MANUAL_DEV === 'confirmed') return;
  const coordinated = env.GYMTRACK_DELIVERY_ENABLED === 'true' && env.CI_JOB_NAME === `deliver_${target}` && ['push','pipeline'].includes(env.CI_PIPELINE_SOURCE);
  const legacyDev = target === 'dev' && env.GYMTRACK_DELIVERY_ENABLED !== 'true' && env.CI_JOB_NAME === 'migrate_dev' && env.CI_PIPELINE_SOURCE === 'push';
  if (!['dev','prod'].includes(target) || env.CI !== 'true' || env.CI_COMMIT_REF_PROTECTED !== 'true' || env.CI_COMMIT_TAG || env.CI_COMMIT_BRANCH !== (target === 'dev' ? 'develop' : 'main') || !(coordinated || legacyDev)) throw new Error('Schema writes require the authorized serialized integration workflow.');
  if (target === 'prod' && (env.GYMTRACK_PROD_ENABLED !== 'true' || env.GYMTRACK_RELEASE_AUTHORIZED !== 'true')) throw new Error('PROD release authorization is missing.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) assertWriteContext(process.argv[2]);
