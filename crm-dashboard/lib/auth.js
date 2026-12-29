'use strict';

// One shared password. The session is a signed, expiring cookie, so it survives a restart;
// changing the password or the feed key signs everyone out.

const { createHash, createHmac, randomBytes, timingSafeEqual } = require('crypto');

const COOKIE = '__Host-crm_session';
const SESSION_MS = 12 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 12;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_CLIENT = 5;
// The client address comes from a header a caller can fake, so all failures share a cap too.
const MAX_TOTAL = 50;

const digest = value => createHash('sha256').update(String(value)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

function clientOf(req) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return forwarded || req.socket.remoteAddress || 'unknown';
}

function createAuth({ password = '', secret }) {
    const ready = password.length >= MIN_PASSWORD_LENGTH;
    const signingKey = createHmac('sha256', secret || randomBytes(32)).update('crm-session:' + password).digest();
    const sign = value => createHmac('sha256', signingKey).update(value).digest('base64url');
    const cookie = (value, maxAge) => COOKIE + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + maxAge;
    const notReady = 'This dashboard is locked until DASHBOARD_PASSWORD is set to at least ' + MIN_PASSWORD_LENGTH + ' characters.';
    let failures = [];

    function signedIn(req) {
        if (!ready) { return false; }
        const found = String(req.headers.cookie || '').split(';').map(part => part.trim())
            .find(part => part.startsWith(COOKIE + '='));
        if (!found) { return false; }
        const [expires, signature = ''] = found.slice(COOKIE.length + 1).split('.');
        return same(signature, sign(expires)) && Number(expires) > Date.now();
    }

    function signIn(req, given) {
        if (!ready) { return { status: 503, message: notReady }; }
        const now = Date.now();
        const client = clientOf(req);
        failures = failures.filter(entry => entry.at > now - WINDOW_MS);
        if (failures.length >= MAX_TOTAL || failures.filter(entry => entry.client === client).length >= MAX_PER_CLIENT) {
            return { status: 429, message: 'Too many attempts. Try again in 15 minutes.', headers: { 'Retry-After': String(WINDOW_MS / 1000) } };
        }
        if (typeof given !== 'string' || !same(given, password)) {
            failures.push({ client, at: now });
            return { status: 401, message: 'That password is not right.' };
        }
        failures = failures.filter(entry => entry.client !== client);
        const expires = String(now + SESSION_MS);
        return { status: 200, headers: { 'Set-Cookie': cookie(expires + '.' + sign(expires), SESSION_MS / 1000) } };
    }

    return { ready, notReady, signedIn, signIn, clearCookie: cookie('', 0) };
}

module.exports = { createAuth };
