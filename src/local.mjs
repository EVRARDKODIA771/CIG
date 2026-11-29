import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createApi } from './api.mjs';

const handle = createApi();
const port = Number(process.env.PORT ?? 3000);

createServer(async (incoming, outgoing) => {
  try {
    const options = { method: incoming.method, headers: incoming.headers };
    if (!['GET', 'HEAD'].includes(incoming.method)) {
      options.body = Readable.toWeb(incoming);
      options.duplex = 'half';
    }
    const response = await handle(new Request(new URL(incoming.url, `http://localhost:${port}`), options));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(400).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`CIG API http://localhost:${port}/api/health`));
