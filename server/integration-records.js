'use strict';

// Reading, creating and updating approved records. Shared by the API (integration-api.js) and the
// sync with the primary app (primary-sync.js), so both follow the same rules.

const { createHash } = require('crypto');
const { ENTITIES, validate, pick, isObject } = require('./integration-schema');
const { buildExport } = require('./voltage-feed');

const MAX_PAGE = 200;
// Marks the records this app sent to the primary app, so they are never taken back in as new ones.
const SENT_PREFIX = 'volt360:';

const digest = value => createHash('sha256').update(String(value)).digest();
const hex = value => digest(value).toString('hex');

class Refusal extends Error {
    constructor(status, code, message, details) {
        super(message);
        Object.assign(this, { status, code, details });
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
    if (externalId.startsWith(SENT_PREFIX)) { throw new Refusal(409, 'circular_record', 'This record came from this app, so it is not taken back in.'); }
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

module.exports = { MAX_PAGE, SENT_PREFIX, Refusal, digest, hex, allRecords, wholeNumber, readRecords, createRecord, updateRecord };
