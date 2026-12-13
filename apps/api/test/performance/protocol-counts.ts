import { createConnection, createServer, type Socket } from 'node:net';
import { once } from 'node:events';

export async function countProtocol(target: URL, probe: (url: string, warmed: () => void) => Promise<void>) {
  const empty = { describe: 0, execute: 0, parse: 0, bind: 0, sync: 0, simple: 0, flights: 0 };
  const cold = { ...empty };
  const warm = { ...empty };
  let counts = cold;
  const sockets = new Set<Socket>();
  let invalid = false;
  const server = createServer((client) => {
    const upstream = createConnection({ host: '127.0.0.1', port: Number(target.port) });
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => { invalid = true; socket.destroy(); });
      socket.on('close', () => {
        sockets.delete(socket);
        (socket === client ? upstream : client).destroy();
      });
    }
    const header = Buffer.alloc(5);
    let filled = 0;
    let skip = 0;
    let startup = true;
    let awaitingReply = false;
    upstream.on('data', () => { awaitingReply = false; });
    client.on('data', (chunk: Buffer) => {
      for (let i = 0; i < chunk.length && !invalid;) {
        if (skip) {
          const consumed = Math.min(skip, chunk.length - i);
          skip -= consumed;
          i += consumed;
          continue;
        }
        const size = startup ? 4 : 5;
        const copied = chunk.copy(header, filled, i, i + Math.min(size - filled, chunk.length - i));
        i += copied;
        filled += copied;
        if (filled < size) break;
        filled = 0;
        skip = header.readUInt32BE(startup ? 0 : 1) - 4;
        if (skip < 0) { invalid = true; break; }
        if (startup) { startup = false; continue; }
        const type = String.fromCharCode(header.readUInt8(0));
        if (type === 'D') counts.describe++;
        if (type === 'E') counts.execute++;
        if (type === 'P') counts.parse++;
        if (type === 'B') counts.bind++;
        if (type === 'S') counts.sync++;
        if (type === 'Q') counts.simple++;
        if ('DEPBQSH'.includes(type) && !awaitingReply) {
          counts.flights++;
          awaitingReply = true;
        }
      }
    });
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback port');
    const local = new URL(target.href);
    local.port = String(address.port);
    await probe(local.href, () => { counts = warm; });
    if (invalid || !cold.execute || !warm.execute) throw new Error('Incomplete PostgreSQL protocol capture');
    return { cold, warm };
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}
