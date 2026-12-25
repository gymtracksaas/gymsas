import type { IncomingMessage, ServerResponse } from 'node:http';

const PREFIX = '/storage/v1/object/';
const BUCKET = 'gymtrack-profile-photos';

export type LocalStorage = {
  objects: Map<string, { bytes: Buffer; contentType: string; createdAt: string }>;
  requests: string[];
  handle: (request: IncomingMessage, response: ServerResponse, url: URL, adminKey: string) => boolean;
};

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

export function createLocalStorage(): LocalStorage {
  const objects: LocalStorage['objects'] = new Map();
  const requests: string[] = [];

  const respond = async (request: IncomingMessage, response: ServerResponse, path: string): Promise<void> => {
    const body = await readBody(request);
    if (request.method === 'POST' && path === `list/${BUCKET}`) {
      const { prefix } = JSON.parse(body.toString('utf8')) as { prefix: string };
      json(response, 200, [...objects].filter(([name]) => name.startsWith(`${prefix}/`))
        .map(([name, object]) => ({ name: name.slice(prefix.length + 1), created_at: object.createdAt })));
      return;
    }
    if (request.method === 'DELETE' && path === BUCKET) {
      const { prefixes } = JSON.parse(body.toString('utf8')) as { prefixes: string[] };
      for (const name of prefixes) objects.delete(name);
      json(response, 200, []);
      return;
    }
    const name = path.startsWith(`${BUCKET}/`) ? path.slice(BUCKET.length + 1) : '';
    if (request.method === 'POST' && name && !objects.has(name)) {
      objects.set(name, { bytes: body, contentType: request.headers['content-type'] ?? '', createdAt: new Date().toISOString() });
      json(response, 200, { Key: path });
      return;
    }
    const object = request.method === 'GET' ? objects.get(name) : undefined;
    if (!object) {
      json(response, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
      return;
    }
    response.writeHead(200, { 'content-type': object.contentType, 'content-length': object.bytes.length });
    response.end(object.bytes);
  };

  return {
    objects,
    requests,
    handle: (request, response, url, adminKey) => {
      if (!url.pathname.startsWith(PREFIX)) return false;
      if (request.headers['apikey'] !== adminKey) {
        json(response, 401, { error: 'unauthorized' });
        return true;
      }
      const path = url.pathname.slice(PREFIX.length);
      requests.push(`${request.method} ${path}`);
      void respond(request, response, path).catch(() => json(response, 500, { error: 'fixture_storage_failed' }));
      return true;
    },
  };
}
