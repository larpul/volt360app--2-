'use strict';

// The server-to-server API another app uses to read, create and update approved records.
// Guide: docs/integration-api.md. Records created here are kept apart from the ones a rep's
// device owns: those can be read, but only the app itself changes them.

const { randomBytes, timingSafeEqual } = require('crypto');
const { ENTITIES, isObject, has } = require('./integration-schema');
const { MAX_PAGE, Refusal, digest, wholeNumber, readRecords, createRecord, updateRecord } = require('./integration-records');
const primary = require('./primary-sync');

const PREFIX = '/api/integration';
const MAX_BODY_BYTES = 32 * 1024;
const MIN_KEY_LENGTH = 32;

const matches = route => route === PREFIX || route.startsWith(PREFIX + '/');

function authorize(headers) {
    const key = process.env.INTEGRATION_API_KEY || '';
    if (key.length < MIN_KEY_LENGTH) {
        throw new Refusal(503, 'not_configured', 'The integration needs an INTEGRATION_API_KEY of at least ' + MIN_KEY_LENGTH + ' characters.');
    }
    const sent = /^Bearer\s+(.+)$/i.exec(String(headers.authorization || ''));
    if (!sent || !timingSafeEqual(digest(sent[1]), digest(key))) {
        throw new Refusal(401, 'unauthorized', 'Missing or wrong integration key.');
    }
}

const describe = () => ({
    ok: true,
    entities: Object.fromEntries(Object.entries(ENTITIES).map(([name, entity]) => [name, {
        actions: entity.write ? ['read', 'create', 'update'] : ['read'],
        writableFields: Object.keys(entity.write || {}),
        requiredFields: Object.keys(entity.write || {}).filter(field => entity.write[field].required),
        readOnlyFields: entity.readOnly
    }]))
});

const allow = (method, ...methods) => {
    if (!methods.includes(method)) { throw new Refusal(405, 'method_not_allowed', 'Use ' + methods.join(' or ') + '.'); }
};

async function run({ method, path, query, readBody, store, fetch }, entry) {
    const [entity, id, ...rest] = path;
    if (!entity) { allow(method, 'GET'); return { status: 200, body: describe() }; }
    if (entity === 'logs' && !id) {
        allow(method, 'GET');
        return { status: 200, body: { ok: true, logs: await store.logs(wholeNumber(query.get('limit'), 50, 1, MAX_PAGE, 'limit')) } };
    }
    // Only another server holding the key can start a sync; this app's pages have no way to.
    if (entity === 'sync' && !rest.length && (!id || id === 'test')) {
        entry.entity = id ? 'sync-test' : 'sync';
        if (id) {
            allow(method, 'POST');
            const input = await readBody(MAX_BODY_BYTES);
            return { status: 200, body: await primary.testConnection({ store, fetch, write: isObject(input) && input.write === true }) };
        }
        allow(method, 'GET', 'POST');
        return { status: 200, body: await (method === 'GET' ? primary.status(store) : primary.sync({ store, fetch })) };
    }
    if (!has(ENTITIES, entity) || rest.length) { throw new Refusal(404, 'unknown_entity', 'This is not an approved entity.'); }
    entry.entity = entity;
    if (id) { entry.recordId = id.slice(0, 120); }
    const change = id ? 'PATCH' : 'POST';
    allow(method, 'GET', ...(ENTITIES[entity].write ? [change] : []));
    if (method === 'GET') { return { status: 200, body: await readRecords(store, entity, id, query) }; }
    const input = await readBody(MAX_BODY_BYTES);
    // Field names only: the log never holds customer data.
    entry.fields = isObject(input) ? Object.keys(input).filter(field => field === 'externalId' || has(ENTITIES[entity].write, field)) : [];
    const result = id ? await updateRecord(store, entity, id, input) : await createRecord(store, entity, input);
    entry.recordId = result.body.record.id;
    return result;
}

function failure(error) {
    if (error instanceof Refusal) {
        return { status: error.status, body: { ok: false, code: error.code, message: error.message, ...(error.details && { details: error.details }) } };
    }
    if (error instanceof SyntaxError) { return { status: 400, body: { ok: false, code: 'invalid_json', message: 'The body is not valid JSON.' } }; }
    // Statuses set while reading the body. Anything else is ours, and its text stays in the server log.
    const status = error.status || error.statusCode;
    const codes = { 400: ['invalid_json', 'The body is not valid JSON.'], 413: ['too_large', 'The body is larger than 32 KB.'], 415: ['wrong_type', 'Send the body as application/json.'] };
    if (codes[status]) { return { status, body: { ok: false, code: codes[status][0], message: codes[status][1] } }; }
    console.error('[integration] failed', error.name, error.code || '');
    return { status: 503, body: { ok: false, code: 'unavailable', message: 'The integration is temporarily unavailable. Try again shortly.' } };
}

// `request` is {method, route, query, headers, readBody, limited, store}; the answer is {status, body}.
async function handle(request) {
    const { method, route, query, headers, limited, store } = request;
    const requestId = 'req_' + randomBytes(9).toString('hex');
    const entry = { id: requestId, at: new Date().toISOString(), method };
    let authorized = false;
    let result;
    try {
        if (await limited()) { throw new Refusal(429, 'rate_limited', 'Too many requests. Try again in a minute.'); }
        authorize(headers);
        authorized = true;
        const path = route.slice(PREFIX.length).split('/').filter(Boolean).map(part => {
            try { return decodeURIComponent(part); } catch { throw new Refusal(400, 'invalid_path', 'The address is not valid.'); }
        });
        result = await run({ method, path, query, readBody: request.readBody, store, fetch: request.fetch }, entry);
    }
    catch (error) { result = failure(error); }
    Object.assign(entry, { status: result.status, code: result.body.code || 'ok' });
    console.log('[integration]', JSON.stringify(entry));
    // Changes and failures are kept. Successful reads, and callers without the key, go to the
    // server output only, so neither can push the useful entries out of the log.
    if (authorized && (method !== 'GET' || result.status >= 400)) {
        try { await store.log(entry); }
        catch (error) { console.error('[integration] log not saved', error.name); }
    }
    return { status: result.status, body: { ...result.body, requestId } };
}

module.exports = { matches, handle };
