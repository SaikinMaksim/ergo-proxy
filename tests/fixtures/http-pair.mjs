import {request} from 'node:http';
import {Duplex, PassThrough} from 'node:stream';

// Pair Node's real HTTP server and client over memory streams. This exercises
// HTTP parsing, headers, incremental writes and close events without binding a port.
export function exchangeWithServer(server, path, {body, method = body === undefined ? 'GET' : 'POST', auth, origin, project, runHeader} = {}) {
  const toClient = new PassThrough();
  const toServer = new PassThrough();
  const clientSocket = Duplex.from({readable:toClient, writable:toServer});
  const serverSocket = Duplex.from({readable:toServer, writable:toClient});
  serverSocket.remoteAddress = '127.0.0.1';
  const headers = {host:'localhost', connection:'close'};
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(payload);
  }
  if (auth) headers.authorization = 'Bearer ' + auth;
  if (origin) headers.origin = origin;
  if (project) headers['x-ergo-proxy-workspace'] = project;
  if (runHeader) headers['x-ergo-proxy-run'] = runHeader;
  server.emit('connection', serverSocket);
  const response = new Promise((resolve, reject) => {
    const req = request({
      path, method, headers, hostname:'localhost', createConnection:() => clientSocket
    }, resolve);
    req.once('error', reject);
    req.end(payload);
  });
  return {response, disconnect() { clientSocket.destroy(); serverSocket.destroy(); }};
}
