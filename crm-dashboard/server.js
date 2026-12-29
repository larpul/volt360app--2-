'use strict';

// Volt360 CRM dashboard: serves the pages in public/ and one signed-in, read-only data route.
// Node built-ins only, so there is nothing to install.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createAuth } = require('./lib/auth');
const { createFeed } = require('./lib/feed');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 4096;
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml'
};
const SECURITY_HEADERS = {
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow'
};

function send(res, status, body, headers) {
    res.writeHead(status, {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...headers
    });
    res.end(JSON.stringify(body));
}

async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) { return null; }
        chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return null; }
}

function serveFile(res, pathname) {
    const file = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
    const type = TYPES[path.extname(file)];
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !type) { return send(res, 404, { ok: false, message: 'Not found.' }); }
    fs.readFile(file, (error, content) => {
        if (error) { return send(res, 404, { ok: false, message: 'Not found.' }); }
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-cache' });
        res.end(content);
    });
}

function createApp(env = process.env) {
    const demo = env.DEMO_MODE === '1';
    const auth = createAuth({ password: env.DASHBOARD_PASSWORD, secret: env.VOLTAGE_API_KEY });
    const feed = createFeed({ url: env.VOLT360_URL, key: env.VOLTAGE_API_KEY, demo });

    async function handle(req, res) {
        let pathname;
        try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
        catch { return send(res, 400, { ok: false, message: 'Bad request.' }); }
        const route = req.method + ' ' + pathname;

        if (route === 'GET /healthz') { return send(res, 200, { ok: true }); }
        if (route === 'GET /api/session') {
            return send(res, 200, { ok: true, ready: auth.ready, signedIn: auth.signedIn(req), demo });
        }
        if (route === 'POST /api/login') {
            if (!/^application\/json/i.test(req.headers['content-type'] || '')) {
                return send(res, 415, { ok: false, message: 'Send JSON.' });
            }
            const body = await readJson(req);
            const result = auth.signIn(req, body && body.password);
            return send(res, result.status, { ok: result.status === 200, message: result.message }, result.headers);
        }
        if (route === 'POST /api/logout') {
            return send(res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie });
        }
        if (route === 'GET /api/data') {
            if (!auth.ready) { return send(res, 503, { ok: false, message: auth.notReady }); }
            if (!auth.signedIn(req)) { return send(res, 401, { ok: false, message: 'Sign in to continue.' }); }
            const result = await feed.load();
            // Not a 5xx: hosting proxies swap those for their own page and the reason is lost.
            return send(res, result.ok ? 200 : 424, { ...result, demo });
        }
        if (req.method === 'GET' && !pathname.startsWith('/api/')) { return serveFile(res, pathname); }
        return send(res, 404, { ok: false, message: 'Not found.' });
    }

    return http.createServer((req, res) => {
        handle(req, res).catch(error => {
            console.error('[dashboard] request failed:', error.message);
            if (!res.headersSent) { send(res, 500, { ok: false, message: 'Something went wrong.' }); }
        });
    });
}

if (require.main === module) {
    const port = Number(process.env.PORT) || 3000;
    createApp().listen(port, '0.0.0.0', () => console.log('[dashboard] listening on ' + port));
}

module.exports = { createApp };
