'use strict';

// Reads Volt360's private feed (GET /api/export) with the server-side key.

const { shape } = require('./shape');
const { demoExport } = require('./demo');

const TIMEOUT_MS = 20000;
const CACHE_MS = 30000;

const fail = message => ({ ok: false, message });

// The key is sent with every request, so plain http is only for a private network name
// such as `localhost` or a container.
function feedAddress(url) {
    try {
        const address = new URL(String(url || '').trim());
        const isPrivate = !address.hostname.includes('.') || address.hostname === '127.0.0.1';
        if (address.protocol !== 'https:' && !(address.protocol === 'http:' && isPrivate)) { return null; }
        return new URL('/api/export', address.origin).href;
    } catch { return null; }
}

function createFeed({ url, key, demo }) {
    const address = feedAddress(url);
    let cached = null;
    let pending = null;

    async function read() {
        if (demo) { return { ok: true, ...shape(demoExport()) }; }
        if (!address) { return fail('Set VOLT360_URL to the https address of the Volt360 app.'); }
        if (!key) { return fail('Set VOLTAGE_API_KEY to the same key the Volt360 app uses.'); }
        let response;
        try {
            response = await fetch(address, {
                headers: { Authorization: 'Bearer ' + key },
                redirect: 'manual',
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
        } catch (error) {
            console.error('[dashboard] feed unreachable:', error.name);
            return fail('Volt360 did not answer. Check that it is running, then try again.');
        }
        if (!response.ok) {
            console.error('[dashboard] feed answered', response.status);
            if (response.status === 401) { return fail('Volt360 refused the key. VOLTAGE_API_KEY must be the same in both apps.'); }
            if (response.status === 503) { return fail('Volt360 is not ready to share data. Check its VOLTAGE_API_KEY and database settings.'); }
            if (response.status >= 300 && response.status < 400) { return fail('VOLT360_URL redirects elsewhere. Use the final address of the Volt360 app.'); }
            return fail('Volt360 answered with an error (' + response.status + '). Check VOLT360_URL.');
        }
        const data = await response.json().catch(() => null);
        if (!data || data.ok !== true) { return fail('The answer was not Volt360 data. Check VOLT360_URL.'); }
        return { ok: true, ...shape(data) };
    }

    // Only good answers are kept, and only briefly, so several open pages share one request.
    async function load() {
        if (cached && cached.at > Date.now() - CACHE_MS) { return cached.result; }
        pending = pending || read().finally(() => { pending = null; });
        const result = await pending;
        if (result.ok) { cached = { at: Date.now(), result }; }
        return result;
    }

    return { load };
}

module.exports = { createFeed, feedAddress };
