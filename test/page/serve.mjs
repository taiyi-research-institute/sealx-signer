#!/usr/bin/env node
// Minimal static file server for the bind/sign test page.
//
// Why not just open the file? The extension's content script is registered with
//   "matches": ["http://*/*", "https://*/*"]
// so it ONLY runs on http(s) pages. On `file://` the SDK's gesture bridge
// (`sealx-component`) and the inpage bridge never load and nothing works. Serving over
// http on 127.0.0.1 makes the page a normal web page as far as the extension is concerned.
//
// Run: node test/page/serve.mjs   (or: npm run serve:page)   →  http://127.0.0.1:5187/
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 5187);
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.resolve(HERE, rel);
  // Confine to this directory (block ../ traversal).
  if (file !== HERE && !file.startsWith(HERE + path.sep)) {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(`Not found: ${rel}`);
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(data);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`▶ Bind/sign test page: http://${HOST}:${PORT}/`);
  console.log('  Ctrl+C to stop.');
});
