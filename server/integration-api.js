'use strict';

// The server-to-server API another app uses to read, create and update approved records.
// Guide: docs/integration-api.md. Records created here are kept apart from the ones a rep's
// device owns: those can be read, but only the app itself changes them.

const { createHash, randomBytes, timingSafeEqual } = require('crypto');
const { ENTITIES, validate, pick, isObject, has } = require('./integration-schema');
const { buildExport } = require('./voltage-feed');

const PREFIX = '/api/integration';
const MAX_BODY_BYTES = 32 * 1024;
const MIN_KEY_LENGTH = 32;
const MAX_PAGE = 200;

const digest = value => createHash('sha256').update(String(value)).digest();
const hex = value => digest(value).toString('hex');

class Refusal extends Error {
    constructor(status, code, message, details) {
        super(message);
        Object.assign(this, { status, code, details });
    }
}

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

const present = (entity, record) => ({
    id: record.id, source: 'integration', editable: true, externalId: record.externalId,
    createdAt: record.createdAt, updatedAt: record.updatedAt, ...pick(entity, record.fields)
});

// A device's record ids are only unique on that device.
function appRecords(entity, data) {
    const idOf = (item, id) => (item.deviceId ? item.deviceId + ':' : '') + id;
    return buildExport(data)[entity].map(item => ({
        id: idOf(item, item.id), source: 'app', editable: false,
        ...pick(entity, item.prospectId ? { ...item, prospectId: idOf(item, item.prospectId) } : item)
    }));
}

async function allRecords(store, entity) {
    const [own, data] = await Promise.all([ENTITIES[entity].write ? store.list(entity) : [], store.appData()]);
    return [...own.map(record => present(entity, record)), ...appRecords(entity, data)];
}

function wholeNumber(value, fallback, min, max, name) {
    if (value === null) { return fallback; }
    const result = Number(value);
    if (!/^\d+$/.test(value) || result < min || result > max) {
        throw new Refusal(400, 'invalid_query', name + ' must be a whole number from ' + min + ' to ' + max + '.');
    }
    return result;
}

async function readRecords(store, entity, id, query) {
    const records = await allRecords(store, entity);
    if (id) {
        const record = records.find(item => item.id === id);
        if (!record) { throw new Refusal(404, 'not_found', 'No record with this id.'); }
        return { ok: true, record };
    }
    const limit = wholeNumber(query.get('limit'), 50, 1, MAX_PAGE, 'limit');
    const offset = wholeNumber(query.get('offset'), 0, 0, 1000000, 'offset');
    const externalId = query.get('externalId');
    const found = externalId === null ? records : records.filter(item => item.externalId === externalId);
    return { ok: true, total: found.length, limit, offset, records: found.slice(offset, offset + limit) };
}

function checkPayload(entity, input, partial) {
    if (!isObject(input)) { throw new Refusal(400, 'invalid_payload', 'Send a JSON object.'); }
    const { errors, values } = validate(ENTITIES[entity].write, input, partial);
    if (errors.length) { throw new Refusal(400, 'validation_failed', 'Some fields are not valid.', errors); }
    return values;
}

const duplicate = record => new Refusal(409, 'duplicate_record', 'A matching record already exists.',
    { existingId: record.id, source: record.source });

async function checkLinks(store, entity, values) {
    if (entity === 'leads' && values.prospectId && !(await allRecords(store, 'prospects')).some(item => item.id === values.prospectId)) {
        throw new Refusal(400, 'validation_failed', 'Some fields are not valid.', [{ field: 'prospectId', message: 'No prospect with this id.' }]);
    }
}

async function createRecord(store, entity, input) {
    const { externalId: sentId, ...payload } = isObject(input) ? input : {};
    const externalId = typeof sentId === 'string' ? sentId.trim() : '';
    if (!/^[\w.:-]{1,100}$/.test(externalId)) {
        throw new Refusal(400, 'validation_failed', 'Some fields are not valid.',
            [{ field: 'externalId', message: 'Required: your own id for this record, up to 100 letters, digits and . _ : -' }]);
    }
    const fields = checkPayload(entity, payload, false);
    const duplicateKey = ENTITIES[entity].duplicateKey(fields);
    const fingerprint = hex(JSON.stringify(fields));

    // Null while nothing stands in the way. A repeat of the same request gets the record it made.
    const existing = async () => {
        const same = (await store.list(entity)).find(record => record.externalId === externalId);
        if (same) {
            if (same.fingerprint === fingerprint) { return { ok: true, created: false, record: present(entity, same) }; }
            throw new Refusal(409, 'external_id_in_use', 'This externalId was already used with different data. Update that record instead.',
                { existingId: same.id, source: 'integration' });
        }
        const match = duplicateKey && (await allRecords(store, entity)).find(item => ENTITIES[entity].duplicateKey(item) === duplicateKey);
        if (match) { throw duplicate(match); }
        return null;
    };

    const before = await existing();
    if (before) { return { status: 200, body: before }; }
    await checkLinks(store, entity, fields);
    const now = new Date().toISOString();
    const record = { id: 'int_' + hex(entity + ':' + externalId).slice(0, 24), externalId, fields, duplicateKey, fingerprint, createdAt: now, updatedAt: now };
    if (await store.insert(entity, record)) { return { status: 201, body: { ok: true, created: true, record: present(entity, record) } }; }
    // Another request stored the same record between the check and the insert.
    const after = await existing();
    if (after) { return { status: 200, body: after }; }
    throw new Refusal(409, 'duplicate_record', 'A matching record already exists.');
}

async function updateRecord(store, entity, id, input) {
    const changes = checkPayload(entity, input, true);
    if (!Object.keys(changes).length) { throw new Refusal(400, 'invalid_payload', 'Send at least one field to change.'); }
    const records = await allRecords(store, entity);
    const current = records.find(item => item.id === id);
    if (!current) { throw new Refusal(404, 'not_found', 'No record with this id.'); }
    if (!current.editable) {
        throw new Refusal(409, 'read_only_record', 'This record belongs to a device using the app, so it can only be changed there.');
    }
    await checkLinks(store, entity, changes);
    const duplicateKey = ENTITIES[entity].duplicateKey({ ...current, ...changes });
    const match = duplicateKey && records.find(item => item.id !== id && ENTITIES[entity].duplicateKey(item) === duplicateKey);
    if (match) { throw duplicate(match); }
    const saved = await store.update(entity, id, { changes, duplicateKey, updatedAt: new Date().toISOString() });
    if (!saved) { throw new Refusal(409, 'duplicate_record', 'A matching record already exists.'); }
    return { status: 200, body: { ok: true, record: present(entity, saved) } };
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

async function run({ method, path, query, readBody, store }, entry) {
    const [entity, id, ...rest] = path;
    if (!entity) { allow(method, 'GET'); return { status: 200, body: describe() }; }
    if (entity === 'logs' && !id) {
        allow(method, 'GET');
        return { status: 200, body: { ok: true, logs: await store.logs(wholeNumber(query.get('limit'), 50, 1, MAX_PAGE, 'limit')) } };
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
        result = await run({ method, path, query, readBody: request.readBody, store }, entry);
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
