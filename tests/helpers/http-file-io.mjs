import { request } from 'node:http';
import { Duplex, PassThrough } from 'node:stream';

// Exercise Node's actual HTTP parser without binding a listening port.
export async function exchange(server, method, path, {headers = {}, body} = {}) {
  const toClient = new PassThrough();
  const toServer = new PassThrough();
  const client = Duplex.from({readable: toClient, writable: toServer});
  const peer = Duplex.from({readable: toServer, writable: toClient});
  server.emit('connection', peer);
  try {
    const response = await new Promise((resolve, reject) => {
      const req = request({
        method, path, headers: {...headers, connection: 'close'}, createConnection: () => client
      }, resolve);
      req.once('error', reject);
      req.end(body);
    });
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    return {status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks)};
  } finally {
    client.destroy();
    peer.destroy();
  }
}
