import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/model.js', ['model.js', 'text/javascript']],
  ['/icons.js', ['icons.js', 'text/javascript']],
  ['/radar.svg', ['radar.svg', 'image/svg+xml']],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']]
]);
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

export function createDashboard(loadSnapshot) {
  let pending;
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const send = (status, body, type = 'text/plain') => {
      res.writeHead(status, { ...headers, 'Content-Type': type + '; charset=utf-8' });
      res.end(body);
    };
    // A loopback bind alone doesn't prevent DNS rebinding or cross-site reads.
    const host = req.headers.host;
    const port = req.socket.localPort;
    const defaultHost = port === 80 && (host === '127.0.0.1' || host === 'localhost');
    if (!defaultHost && host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
      return send(403, 'Use the local address printed by Worktree Radar.');
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(405, 'Read-only dashboard.');
    }
    if (req.url === '/api/snapshot') {
      const origin = req.headers.origin;
      const site = req.headers['sec-fetch-site'];
      if (req.headers['x-radar-request'] !== '1'
        || (origin !== undefined && origin !== 'http://' + host)
        || (site !== undefined && !['same-origin', 'none'].includes(site))) {
        return send(403, 'Open the local dashboard to refresh.');
      }
      try {
        // Every tab awaiting a refresh shares the same read of the workspace.
        pending ??= Promise.resolve().then(loadSnapshot).finally(() => { pending = undefined; });
        const data = await pending;
        return send(200, JSON.stringify(data), 'application/json');
      } catch {
        return send(503, JSON.stringify({
          error: 'Scan failed. Check that Git is installed and the roots are readable, then refresh.'
        }), 'application/json');
      }
    }
    const asset = assets.get(req.url);
    if (!asset) return send(404, 'Not found.');
    const [file, type] = asset;
    try {
      const bytes = await readFile(new URL('../public/' + file, import.meta.url));
      return send(200, bytes, type);
    } catch {
      return send(500, 'Dashboard asset unavailable. Check the installation.');
    }
  });
  return server;
}

export async function listenLocal(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve('http://127.0.0.1:' + server.address().port);
    });
  });
}
