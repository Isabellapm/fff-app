#!/usr/bin/env node
/* Minimal static server for FFF: local previews, E2E and load tests. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createGroupsApi } = require('./groups-api');
const { createAlexaApi } = require('./alexa-api');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || (process.argv.find((a) => a.startsWith('--port=')) || '').split('=')[1] || 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json'
};

const TEXT_TYPES = new Set(['text/html', 'text/css', 'text/javascript', 'application/json']);

const headers = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'self'"
};

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const rel = decoded === '/' ? '/index.html' : decoded;
  const file = path.resolve(ROOT, '.' + rel);
  if (!file.startsWith(ROOT + path.sep) && file !== path.join(ROOT, 'index.html')) return null;
  return file;
}

const groups = createGroupsApi({ file: process.env.FFF_GROUPS_FILE || path.join(__dirname, 'data', 'groups.json') });

const alexa = createAlexaApi();
// Orígenes externos que pueden llamar a la API (p. ej. la copia en GitHub Pages). Separados por comas.
const CORS_ORIGINS = new Set((process.env.FFF_CORS_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean));
// Detrás de un proxy (Render, Fly…) la IP real llega en X-Forwarded-For; sin esto el límite por IP agruparía a todos.
const TRUST_PROXY = process.env.FFF_TRUST_PROXY === '1';
function clientIp(req) {
  if (TRUST_PROXY) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress;
}
function corsHeaders(req) {
  const origin = String(req.headers.origin || '').replace(/\/$/, '');
  if (!origin || !CORS_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-fff-member',
    'Access-Control-Max-Age': '600',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    Vary: 'Origin'
  };
}

const route = (m, u, h, b, ip) => (u.startsWith('/api/alexa/') ? alexa : groups).handle(m, u, h, b, ip);

function api(req, res) {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') {
    res.writeHead(cors['Access-Control-Allow-Origin'] ? 204 : 403, { ...headers, ...cors });
    res.end();
    return;
  }
  const send = (r) => {
    const payload = JSON.stringify(r.body);
    res.writeHead(r.status, { ...headers, ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(payload) });
    res.end(payload);
  };
  const ip = clientIp(req);
  if (req.method === 'GET') return send(route('GET', req.url, req.headers, '', ip) || { status: 404, body: { error: 'No encontrado' } });
  if (req.method !== 'POST') return send({ status: 405, body: { error: 'Método no permitido' } });
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
  req.on('end', () => send(route('POST', req.url, req.headers, body, ip) || { status: 404, body: { error: 'No encontrado' } }));
}

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('ok');
    return;
  }
  if (req.url.startsWith('/api/')) return api(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...headers, Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }

  const file = safePath(req.url.split('?')[0]);
  if (!file) {
    res.writeHead(400, headers);
    res.end('Bad request');
    return;
  }

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const noCache = ['.html', '.js', '.css', '.json'].includes(ext); // sin hash en el nombre: revalidar siempre
    const cache = noCache ? 'no-cache' : 'public, max-age=31536000, immutable';
    const acceptEncoding = req.headers['accept-encoding'] || '';
    const canGzip = TEXT_TYPES.has(type.split(';')[0]) && stat.size > 1024 && /gzip/.test(acceptEncoding);

    fs.readFile(file, (readErr, data) => {
      if (readErr) {
        res.writeHead(500, headers);
        res.end('Server error');
        return;
      }

      let payload = data;
      const extra = {};
      if (canGzip) {
        payload = zlib.gzipSync(data);
        extra['Content-Encoding'] = 'gzip';
        extra.Vary = 'Accept-Encoding';
      }

      res.writeHead(200, {
        ...headers,
        ...extra,
        'Content-Type': type,
        'Cache-Control': cache,
        'Content-Length': payload.length
      });

      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(payload);
    });
  });
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

if (require.main === module) {
  const HOST = process.env.HOST || '127.0.0.1';
  server.listen(PORT, HOST, () => console.log(`FFF running at http://${HOST}:${PORT}`));
}
module.exports = { server };