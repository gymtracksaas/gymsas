import { createServer } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { MAX_PROFILE_PHOTO_BYTES, readProfilePhoto } from './photo-file.js';

function incoming(bytes: Buffer, type: string) {
  return Object.assign(Readable.from([bytes]), { headers: { 'content-type': type } });
}

describe('profile photo input', () => {
  it('accepts a supported type up to the exact size limit', async () => {
    const bytes = Buffer.alloc(MAX_PROFILE_PHOTO_BYTES);
    await expect(readProfilePhoto(incoming(bytes, 'image/png'))).resolves.toEqual({ bytes, type: 'image/png' });
  });

  it('distinguishes an unsupported type from an oversized body', async () => {
    await expect(readProfilePhoto(incoming(Buffer.alloc(1), 'image/svg+xml'))).rejects.toEqual(new CustomerDomainError('INVALID_PHOTO'));
    await expect(readProfilePhoto(incoming(Buffer.alloc(MAX_PROFILE_PHOTO_BYTES + 1), 'image/png'))).rejects.toEqual(new CustomerDomainError('PHOTO_TOO_LARGE'));
  });

  it('refuses a streamed oversized body and keeps the connection usable', async () => {
    const server = createServer((request, response) => {
      void readProfilePhoto(request)
        .then(() => 200, (error: unknown) => error instanceof CustomerDomainError ? error.getStatus() : 500)
        .then((status) => response.writeHead(status).end());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = connect((server.address() as AddressInfo).port, '127.0.0.1');
    try {
      const statuses = await new Promise<string[]>((resolve, reject) => {
        let received = '';
        client.on('error', reject);
        client.on('data', (data) => {
          received += data.toString('latin1');
          const answered = [...received.matchAll(/HTTP\/1\.1 (\d{3})/g)].map((match) => match[1] ?? '');
          if (answered.length === 2) resolve(answered);
        });
        const send = (size: number, sent?: () => void) => {
          client.write(`PUT / HTTP/1.1\r\nHost: localhost\r\nContent-Type: image/png\r\nContent-Length: ${size}\r\n\r\n`);
          client.write(Buffer.alloc(size), sent);
        };
        send(16 * MAX_PROFILE_PHOTO_BYTES, () => send(1));
      });
      expect(statuses).toEqual(['413', '200']);
    } finally {
      client.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
