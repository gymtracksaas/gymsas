import { pathToFileURL } from 'node:url';

const BUCKET = 'gymtrack-profile-photos';
const SETTINGS = { public: false, file_size_limit: 50_000, allowed_mime_types: ['image/webp'] };
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const USAGE = 'Usage: node --env-file=<env file> scripts/db/profile-photo-bucket.mjs --check | --apply <Supabase host>';

function matches(bucket) {
  return bucket.public === SETTINGS.public
    && Number(bucket.file_size_limit) === SETTINGS.file_size_limit
    && JSON.stringify(bucket.allowed_mime_types) === JSON.stringify(SETTINGS.allowed_mime_types);
}

async function readBucket(send) {
  const response = await send('GET', `/${BUCKET}`);
  if (response.ok) return response.json();
  const body = await response.json().catch(() => ({}));
  if (body?.code === 'NoSuchBucket' || body?.error === 'Bucket not found') return null;
  throw new Error(`Reading the bucket failed with HTTP ${response.status}`);
}

export async function provisionPhotoBucket({ args, env, request = fetch }) {
  const [mode, host, ...rest] = args;
  if (rest.length > 0 || (mode !== '--check' && mode !== '--apply') || (mode === '--check') !== (host === undefined)) throw new Error(USAGE);
  const secret = env.SUPABASE_SECRET_KEY;
  if (!env.SUPABASE_URL || !secret) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY are required');
  const target = new URL(env.SUPABASE_URL);
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && LOOPBACK_HOSTS.includes(target.hostname))) {
    throw new Error('SUPABASE_URL must use https://, or http:// on a loopback host');
  }
  if (mode === '--apply' && host !== target.host) throw new Error('The named host does not match SUPABASE_URL');
  const send = (method, path, body) => request(new URL(`/storage/v1/bucket${path}`, target), {
    method,
    headers: {
      apikey: secret,
      ...(secret.startsWith('sb_secret_') ? {} : { authorization: `Bearer ${secret}` }),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });

  const current = await readBucket(send);
  if (current && matches(current)) return `${target.host}: ${BUCKET} is ready`;
  if (mode === '--check') throw new Error(`${target.host}: ${BUCKET} is ${current ? 'misconfigured' : 'missing'}`);
  const response = current
    ? await send('PUT', `/${BUCKET}`, SETTINGS)
    : await send('POST', '', { id: BUCKET, name: BUCKET, ...SETTINGS });
  if (!response.ok) throw new Error(`Saving the bucket failed with HTTP ${response.status}`);
  const saved = await readBucket(send);
  if (!saved || !matches(saved)) throw new Error('The saved bucket does not match the required settings');
  return `${target.host}: ${BUCKET} ${current ? 'updated' : 'created'}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await provisionPhotoBucket({ args: process.argv.slice(2), env: process.env }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Bucket provisioning failed');
    process.exitCode = 1;
  }
}
