'use strict';

// Keeps approved records in step with the primary app. Guide: docs/primary-app-sync.md.
// Each record has one owner. Records entered here are sent and updated there; records that belong
// to the primary app are stored and updated here. Neither side sends a record back to its owner,
// so a change can never travel in a circle.

const { randomBytes } = require('crypto');
const { isDeepStrictEqual } = require('util');
const { ENTITIES, isObject } = require('./integration-schema');
const { SENT_PREFIX, Refusal, hex, allRecords, createRecord, updateRecord } = require('./integration-records');
const { SAMPLE_CUSTOMER } = require('./voltage-feed');
const { MAPPING, clean, toRemote, toLocal } = require('./primary-mapping');
const { PrimaryError, config, createClient } = require('./primary-client');

const RUN_MS = 45000;
const PAGE = 100;
const MAX_PAGES = 100;
const MAX_OUTAGES = 3;
const MAX_PROBLEMS = 50;
const TEST_RECORD = { name: 'Integration Test (safe to delete)', phone: '555-555-0100' };

const enabled = () => process.env.PRIMARY_SYNC_ENABLED === 'true';
// A passed test counts only for the address, key and mapping it ran with.
const fingerprint = settings => hex(JSON.stringify([settings.url, settings.key, MAPPING]));
const state = async (store, id) => (await store.list('state')).find(item => item.id === id);

function settingsOrRefuse() {
    const settings = config();
    if (!settings) {
        throw new Refusal(503, 'not_configured', 'Set PRIMARY_APP_URL (an https address) and PRIMARY_APP_INTEGRATION_KEY (at least 16 characters).');
    }
    return settings;
}

async function isTested(store, settings) {
    const test = await state(store, 'test');
    return !!test && test.passed && test.fingerprint === fingerprint(settings);
}

async function status(store) {
    const settings = config();
    const { id, ...lastRun } = await state(store, 'last-run') || {};
    return { ok: true, configured: !!settings, tested: !!settings && await isTested(store, settings), enabled: enabled(), lastRun: id ? lastRun : null };
}

// ---- Sync ----

class Run {
    constructor(store, client, deadline) {
        Object.assign(this, { store, client, deadline, id: 'run_' + randomBytes(9).toString('hex'), counts: {}, problems: [], outages: 0 });
    }

    async load() {
        this.links = new Map((await this.store.list('link')).map(link => [link.id, link]));
    }

    // A link says which primary record a local one matches. `ours` is false when the primary app
    // already had the record: then it is only pointed to, never changed.
    async link(entity, localId, values) {
        const link = { id: entity + '|' + localId, entity, localId, ...values };
        const { id, ...data } = link;
        await this.store.put('link', id, data);
        this.links.set(id, link);
    }

    linkOf(entity, localId) { return this.links.get(entity + '|' + localId); }

    linkTo(entity, remoteId) {
        const found = [...this.links.values()].filter(link => link.entity === entity && link.remoteId === remoteId);
        return found.find(link => link.ours) || found[0];
    }

    outOfTime() { return Date.now() >= this.deadline; }

    count(direction, entity, result) {
        const totals = (this.counts[entity] ||= { received: {}, sent: {} })[direction];
        totals[result] = (totals[result] || 0) + 1;
    }

    // Counts a result. Changes and failures are logged too, with field names but never values.
    async note(direction, entity, recordId, result, extra = {}) {
        this.count(direction, entity, result);
        const entry = { direction, entity, recordId, result, ...extra };
        if (!['created', 'updated'].includes(result) && this.problems.length < MAX_PROBLEMS) { this.problems.push(entry); }
        const saved = { id: 'sync_' + randomBytes(9).toString('hex'), at: new Date().toISOString(), method: 'SYNC', runId: this.id, ...entry };
        console.log('[integration]', JSON.stringify(saved));
        try { await this.store.log(saved); }
        catch (error) { console.error('[integration] log not saved', error.name); }
    }

    // Handles one record. Its failure does not stop the others, unless the primary app is
    // refusing the key or stays unreachable.
    async guard(direction, entity, recordId, work) {
        try {
            await work();
            this.outages = 0;
        }
        catch (error) {
            const known = error instanceof PrimaryError || error instanceof Refusal;
            if (!known) { throw error; }
            await this.note(direction, entity, recordId, 'failed', { code: error.code });
            if (error.refused || (error.outage && ++this.outages >= MAX_OUTAGES)) { throw error; }
        }
    }
}

async function fetchAll(run, entity) {
    const found = new Map();
    for (let page = 0; page < MAX_PAGES && !run.outOfTime(); page++) {
        const records = await run.client.list(MAPPING[entity].remote, PAGE, page * PAGE);
        const before = found.size;
        records.filter(record => isObject(record) && record.id).forEach(record => found.set(String(record.id), record));
        // A page with nothing new also ends it, in case the primary app ignores `offset`.
        if (records.length < PAGE || found.size === before) { break; }
    }
    return [...found.values()];
}

async function receiveOne(run, entity, record, known) {
    const { store } = run;
    const remoteId = String(record.id);
    const externalId = String(record.externalId || '');
    if (externalId.startsWith(SENT_PREFIX)) {
        // Ours. If a run stopped before saving the link, this restores it.
        const localId = externalId.slice(SENT_PREFIX.length);
        if (known.byId.has(localId) && !run.linkOf(entity, localId)?.ours) { await run.link(entity, localId, { remoteId, ours: true, hash: '' }); }
        return;
    }
    const link = run.linkTo(entity, remoteId);
    if (link?.ours) { return; }

    const mapped = toLocal(entity, record);
    if (entity === 'leads' && mapped.prospectId) {
        const prospect = run.linkTo('prospects', String(mapped.prospectId))?.localId
            || known.prospects.find(item => item.externalId === String(mapped.prospectId))?.id;
        if (!prospect) { run.count('received', entity, 'waitingForProspect'); return; }
        mapped.prospectId = prospect;
    }
    const { values, dropped, usable } = clean(entity, mapped);
    if (!usable) { await run.note('received', entity, remoteId, 'invalid', { fields: dropped }); return; }
    const hash = hex(JSON.stringify(values));
    if (link && link.hash === hash) { run.count('received', entity, 'alreadyHere'); return; }

    const current = known.byExternalId.get(remoteId);
    if (!current) {
        try {
            const { body } = await createRecord(store, entity, { ...values, externalId: remoteId });
            await run.note('received', entity, body.record.id, 'created', dropped.length ? { dropped } : {});
        }
        catch (error) {
            const localId = error.code === 'duplicate_record' && error.details?.existingId;
            if (!localId) { throw error; }
            const local = known.byId.get(localId);
            await run.link(entity, localId, { remoteId, ours: false, hash, key: local ? ENTITIES[entity].duplicateKey(local) : '' });
            run.count('received', entity, 'alreadyHere');
        }
        return;
    }
    // A field the primary app leaves out is kept; one it sends as null is cleared.
    const now = clean(entity, current).values;
    const changes = Object.fromEntries(Object.keys(MAPPING[entity].fields)
        .filter(field => (values[field] === undefined ? mapped[field] === null && now[field] !== undefined : !isDeepStrictEqual(values[field], now[field])))
        .map(field => [field, values[field] ?? null]));
    if (!Object.keys(changes).length) { run.count('received', entity, 'unchanged'); return; }
    await updateRecord(store, entity, current.id, changes);
    await run.note('received', entity, current.id, 'updated', { fields: Object.keys(changes), ...(dropped.length && { dropped }) });
}

async function receive(run, entity) {
    const remote = await fetchAll(run, entity);
    const local = await allRecords(run.store, entity);
    const known = {
        byId: new Map(local.map(item => [item.id, item])),
        byExternalId: new Map(local.filter(item => item.externalId).map(item => [item.externalId, item])),
        prospects: entity === 'leads' ? await allRecords(run.store, 'prospects') : []
    };
    for (const record of remote) {
        if (run.outOfTime()) { return; }
        await run.guard('received', entity, String(record.id).slice(0, 120), () => receiveOne(run, entity, record, known));
    }
}

async function sendOne(run, entity, item, prospects) {
    const { remote, fields } = MAPPING[entity];
    const { values, dropped, usable } = clean(entity, item);
    if (!usable) { run.count('sent', entity, 'incomplete'); return; }
    if (entity === 'leads') {
        const prospect = prospects.get(values.prospectId);
        const remoteId = prospect && (prospect.source === 'integration' ? prospect.externalId : run.linkOf('prospects', prospect.id)?.remoteId);
        if (!remoteId) { run.count('sent', entity, 'waitingForProspect'); return; }
        values.prospectId = remoteId;
    }
    const key = ENTITIES[entity].duplicateKey(item);
    const hash = hex(JSON.stringify(values));
    const link = run.linkOf(entity, item.id);
    if (link?.ours) {
        if (link.hash === hash) { run.count('sent', entity, 'unchanged'); return; }
        const cleared = Object.entries(fields).filter(([local]) => values[local] === undefined && !dropped.includes(local)).map(([, name]) => [name, null]);
        await run.client.update(remote, link.remoteId, { ...toRemote(entity, values), ...Object.fromEntries(cleared) });
        await run.link(entity, item.id, { remoteId: link.remoteId, ours: true, hash });
        await run.note('sent', entity, item.id, 'updated', dropped.length ? { dropped } : {});
        return;
    }
    if (link && link.key === key) { run.count('sent', entity, 'alreadyThere'); return; }
    try {
        const { id } = await run.client.create(remote, { ...toRemote(entity, values), externalId: SENT_PREFIX + item.id });
        await run.link(entity, item.id, { remoteId: id, ours: true, hash });
        await run.note('sent', entity, item.id, 'created', dropped.length ? { dropped } : {});
    }
    catch (error) {
        const remoteId = error.code === 'duplicate_record' && error.details?.existingId;
        if (!remoteId) { throw error; }
        await run.link(entity, item.id, { remoteId: String(remoteId), ours: false, key });
        run.count('sent', entity, 'alreadyThere');
    }
}

async function send(run, entity) {
    const prospects = entity === 'leads' ? new Map((await allRecords(run.store, 'prospects')).map(item => [item.id, item])) : null;
    const own = (await allRecords(run.store, entity)).filter(item => item.source === 'app'
        && !(entity === 'customers' && SAMPLE_CUSTOMER.test(item.id.split(':').pop())));
    for (const item of own) {
        if (run.outOfTime()) { return; }
        await run.guard('sent', entity, item.id, () => sendOne(run, entity, item, prospects));
    }
}

async function sync({ store, fetch, wait }) {
    const settings = settingsOrRefuse();
    if (!enabled()) { throw new Refusal(409, 'sync_disabled', 'Set PRIMARY_SYNC_ENABLED to true once the connection test has passed.'); }
    if (!await isTested(store, settings)) {
        throw new Refusal(409, 'test_required', 'Run POST /api/integration/sync/test with {"write":true} first. A changed address, key or mapping needs a new test.');
    }
    const deadline = Date.now() + RUN_MS;
    const run = new Run(store, createClient({ ...settings, fetch, deadline, wait }), deadline);
    if (!await store.acquire(run.id)) { throw new Refusal(409, 'sync_running', 'A sync is already running.'); }
    const startedAt = new Date().toISOString();
    let stopped = null;
    try {
        await run.load();
        for (const [entity, { send: sends, receive: receives }] of Object.entries(MAPPING)) {
            let readable = true;
            // Reading first finds records both apps already have, before any are sent.
            if (receives) {
                try { await receive(run, entity); }
                catch (error) {
                    if (!(error instanceof PrimaryError) || error.refused || error.outage) { throw error; }
                    readable = false;
                    await run.note('received', entity, undefined, 'failed', { code: error.code });
                }
            }
            if (sends && readable) { await send(run, entity); }
        }
    }
    catch (error) {
        if (!(error instanceof PrimaryError)) { throw error; }
        stopped = error.code;
    }
    finally { await store.release(run.id); }
    const summary = { runId: run.id, startedAt, finishedAt: new Date().toISOString(), complete: !stopped && !run.outOfTime(), counts: run.counts, problems: run.problems };
    await store.put('state', 'last-run', { ...summary, ...(stopped && { stopped }) });
    if (stopped) { throw new Refusal(502, 'primary_' + (stopped === 'unauthorized' ? 'refused' : 'failed'), 'The primary app stopped the sync. The next run continues from here.', { stopped, ...summary }); }
    return { ok: true, ...summary };
}

// ---- Connection test ----

// Without `write` it only reads. With it, one marked test customer is created and changed in the
// primary app; that full test is what allows a sync.
async function testConnection({ store, fetch, wait, write }) {
    const settings = settingsOrRefuse();
    const client = createClient({ ...settings, fetch, wait, deadline: Date.now() + RUN_MS });
    const checks = [];
    const check = async (name, work) => {
        let problem;
        try { problem = await work(); }
        catch (error) {
            if (!(error instanceof PrimaryError)) { throw error; }
            problem = error.code;
        }
        checks.push({ name, passed: !problem, ...(problem && { problem }) });
        return !problem;
    };

    await check('A wrong key is refused', async () => {
        const stranger = createClient({ ...settings, key: 'wrong-' + randomBytes(16).toString('hex'), fetch, wait, deadline: Date.now() + RUN_MS });
        try { await stranger.list(MAPPING.customers.remote, 1, 0); }
        catch (error) {
            if (error.refused) { return null; }
            throw error;
        }
        return 'The primary app answered a request with a wrong key.';
    });
    for (const [entity, { remote, fields }] of Object.entries(MAPPING)) {
        await check('Reads ' + entity, async () => {
            const records = (await client.list(remote, 5, 0)).filter(isObject);
            const absent = Object.keys(fields).filter(field => ENTITIES[entity].write[field].required
                && records.some(record => toLocal(entity, record)[field] === undefined));
            return absent.length ? 'Required fields are missing, check the mapping: ' + absent.join(', ') : null;
        });
    }
    if (write && checks.every(item => item.passed)) {
        const { remote, fields } = MAPPING.customers;
        const data = { ...toRemote('customers', TEST_RECORD), externalId: SENT_PREFIX + 'test' };
        let id;
        const created = await check('Creates a test customer', async () => { id = (await client.create(remote, data)).id; });
        if (created) {
            await check('Does not duplicate it when sent again', async () =>
                ((await client.create(remote, data)).id === id ? null : 'A second record was created for the same externalId.'));
            await check('Updates it and reads the change back', async () => {
                const phone = '555-555-01' + String(10 + Math.floor(Math.random() * 90));
                await client.update(remote, id, { [fields.phone]: phone });
                const record = await client.read(remote, id);
                if (record[fields.phone] !== phone) { return 'The change was not saved.'; }
                return record.externalId === data.externalId ? null : 'The record came back without its externalId.';
            });
            await check('Puts the test customer back', async () => { await client.update(remote, id, { [fields.phone]: TEST_RECORD.phone }); });
        }
    }
    const passed = checks.every(item => item.passed);
    // A failed test closes the gate; a read-only pass leaves it as it was.
    if (write || !passed) { await store.put('state', 'test', { passed: passed && !!write, at: new Date().toISOString(), fingerprint: fingerprint(settings) }); }
    return { ok: passed, write: !!write, checks, syncAllowed: enabled() && await isTested(store, settings) };
}

module.exports = { sync, testConnection, status };
