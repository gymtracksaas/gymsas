import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';

export const proofServer = createServer((request, response) => {
  const name = new URL(request.url, 'http://localhost').searchParams.get('name') ?? '';
  response.end(execFileSync('sh', ['-c', `printf %s ${name}`]));
});
