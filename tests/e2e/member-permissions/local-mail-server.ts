import { createServer, type Server } from 'node:http';

export const LOCAL_MAIL_KEY = 'local-fixture-mail-key';

export type LocalMailMessage = {
  to: readonly string[];
  subject: string;
  text: string;
  html: string;
};

export type LocalMailServer = {
  url: string;
  messages: () => readonly LocalMailMessage[];
  credentialFor: (email: string) => string;
  close: () => Promise<void>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function startLocalMailServer(): Promise<LocalMailServer> {
  const stored: LocalMailMessage[] = [];
  const server: Server = createServer((request, response) => {
    response.setHeader('access-control-allow-origin', request.headers.origin ?? '*');
    response.setHeader('access-control-allow-headers', 'authorization, apikey, content-type, idempotency-key');
    response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'POST' && url.pathname === '/emails') {
      if (request.headers.authorization !== `Bearer ${LOCAL_MAIL_KEY}`) {
        response.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        let body: unknown;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: 'invalid_request' }));
          return;
        }
        if (
          !isRecord(body) ||
          !Array.isArray(body['to']) ||
          !body['to'].every((entry) => typeof entry === 'string') ||
          typeof body['subject'] !== 'string' ||
          typeof body['text'] !== 'string' ||
          typeof body['html'] !== 'string'
        ) {
          response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: 'invalid_request' }));
          return;
        }
        stored.push({
          to: [...body['to']] as string[],
          subject: body['subject'] as string,
          text: body['text'] as string,
          html: body['html'] as string,
        });
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ id: `local-mail-${stored.length}` }));
      })();
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'not_found' }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  let closed = false;
  return {
    url: `http://127.0.0.1:${port}`,
    messages: () => [...stored],
    credentialFor: (email) => {
      for (let index = stored.length - 1; index >= 0; index -= 1) {
        const message = stored[index]!;
        if (!message.to.includes(email)) continue;
        const match = /Temporary password: ([^\s<]+)/.exec(message.text);
        if (match?.[1]) return match[1];
      }
      throw new Error(`No delivered credential for ${email}.`);
    },
    close: () =>
      new Promise<void>((resolve) => {
        if (closed) {
          resolve();
          return;
        }
        closed = true;
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
