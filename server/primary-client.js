'use strict';

// The only code that calls the primary app. It is one backend function there that takes
// POST {action, entity, id, data, limit, offset}. Contract: docs/primary-app-sync.md.

const DEFAULT_PATH = '/functions/solar360Integration';
const MIN_KEY_LENGTH = 16;
const ATTEMPTS = 3;
const TIMEOUT_MS = 8000;
const MAX_WAIT_MS = 5000;

class PrimaryError extends Error {
    constructor(code, status, details) {
        super(code);
        Object.assign(this, { code, status, details });
        // These say nothing about the record that was sent: the next call would fail the same way.
        this.refused = status === 401 || status === 403;
        this.outage = !status || status === 429 || status >= 500;
    }
}

// Null when either secret is missing or unusable.
function config() {
    const key = (process.env.PRIMARY_APP_INTEGRATION_KEY || '').trim();
    let url;
    try { url = new URL((process.env.PRIMARY_APP_URL || '').trim()); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || key.length < MIN_KEY_LENGTH) { return null; }
    if (url.pathname === '/') { url.pathname = DEFAULT_PATH; }
    return { url: url.href, key };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// `deadline` is when the caller must be done; no attempt starts or lasts beyond it.
function createClient({ url, key, fetch = globalThis.fetch, deadline = Infinity, wait = pause }) {
    async function attempt(payload) {
        const timeout = Math.max(1, Math.min(TIMEOUT_MS, deadline - Date.now()));
        let response;
        let answer;
        try {
            response = await fetch(url, {
                method: 'POST',
                // Following a redirect could hand the key to another address.
                redirect: 'error',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Integration-Key': key },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(timeout)
            });
            answer = await response.text();
        }
        catch { throw new PrimaryError('primary_unreachable'); }
        let body;
        try { body = JSON.parse(answer); } catch { body = null; }
        if (!response.ok) {
            const code = typeof body?.code === 'string' && /^[a-z_]{1,40}$/.test(body.code) ? body.code : 'http_' + response.status;
            const error = new PrimaryError(code, response.status, body?.details);
            error.retryAfter = Number(response.headers.get('retry-after')) * 1000 || 0;
            throw error;
        }
        if (!body || typeof body !== 'object' || body.ok === false) { throw new PrimaryError('unexpected_answer', 422); }
        return body;
    }

    // Repeating a create is safe: it carries an externalId the primary app recognises.
    async function call(payload) {
        for (let tries = 1; ; tries++) {
            try { return await attempt(payload); }
            catch (error) {
                const delay = Math.min(MAX_WAIT_MS, Math.max(error.retryAfter || 0, 300 * 2 ** (tries - 1) + Math.random() * 200));
                if (!error.outage || tries === ATTEMPTS || Date.now() + delay >= deadline) { throw error; }
                await wait(delay);
            }
        }
    }

    const oneRecord = body => {
        if (!/^[\w.:-]{1,100}$/.test(body.record?.id || '')) { throw new PrimaryError('unexpected_answer', 422); }
        return body.record;
    };
    return {
        async list(entity, limit, offset) {
            const body = await call({ action: 'read', entity, limit, offset });
            if (!Array.isArray(body.records)) { throw new PrimaryError('unexpected_answer', 422); }
            return body.records;
        },
        read: async (entity, id) => oneRecord(await call({ action: 'read', entity, id })),
        create: async (entity, data) => oneRecord(await call({ action: 'create', entity, data })),
        update: async (entity, id, data) => oneRecord(await call({ action: 'update', entity, id, data }))
    };
}

module.exports = { PrimaryError, config, createClient };
