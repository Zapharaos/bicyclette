// Production server of the frontend image: serves the built app and forwards /api to the backend,
// so the whole stack has one entry point (same origin: no CORS). HTTPS is done by the reverse proxy in front.
// No dependencies: node:http only.
import { createReadStream, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

const PORT = Number(process.env.PORT || 4000);
const API = new URL(process.env.API_PROXY_TARGET || 'http://backend:3000');
const ROOT = join(import.meta.dirname, 'browser');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // Web Bluetooth (trainer, heart rate) is the one device API the app needs.
  'Permissions-Policy': 'bluetooth=(self), camera=(), microphone=(), geolocation=()',
  // Strict CSP: only our own scripts and self-hosted fonts.
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
    "img-src 'self' data: blob: https://*.cloudfront.net https://tile.openstreetmap.org; " +
    "connect-src 'self' https://nominatim.openstreetmap.org; object-src 'none'; base-uri 'self'; " +
    "form-action 'self'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

const HASHED = /-[0-9A-Z]{8}\.(js|css)$/;

function proxy(req, res) {
  // Append the peer address, like any proxy (the backend counts trusted proxies from the right)
  const xff = req.headers['x-forwarded-for'];
  const peer = req.socket.remoteAddress ?? '';
  const headers = { ...req.headers, 'x-forwarded-for': xff ? `${xff}, ${peer}` : peer };
  const upstream = request(
    { host: API.hostname, port: API.port || 80, method: req.method, path: req.url, headers },
    (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
}

function file(path) {
  try {
    const st = statSync(path);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  let path = normalize(join(ROOT, pathname));
  // Path traversal: never leave the app folder.
  if (path !== ROOT && !path.startsWith(ROOT + sep)) {
    res.writeHead(404).end();
    return;
  }
  let st = file(path);
  // Client-side routes all serve the app.
  if (!st) {
    path = join(ROOT, 'index.html');
    st = file(path);
  }
  const isIndex = path.endsWith('index.html');
  res.writeHead(200, {
    'Content-Type': TYPES[extname(path)] || 'application/octet-stream',
    'Content-Length': st.size,
    // Bundles have hashed names: cache them for good; the entry point is always checked.
    'Cache-Control': HASHED.test(path)
      ? 'public, max-age=31536000, immutable'
      : isIndex
        ? 'no-cache'
        : 'public, max-age=3600',
  });
  if (req.method === 'HEAD') res.end();
  else createReadStream(path).pipe(res);
}

createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  if (req.url === '/api' || req.url.startsWith('/api/')) proxy(req, res);
  else serveStatic(req, res);
}).listen(PORT, () => console.log(`frontend on :${PORT}, /api -> ${API.origin}`));
