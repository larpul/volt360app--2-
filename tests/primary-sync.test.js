'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { handle } = require('../server/integration-api');
const { fileStore } = require('../server/integration-store');

const KEY = 'test-integration-key-'.padEnd(40, 'x');
const PRIMARY_KEY = 'primary-key-'.padEnd(40, 'y');
const VARS = { INTEGRATION_API_KEY: KEY, PRIMARY_APP_URL: 'https://primary.example', PRIMARY_APP_INTEGRATION_KEY: PRIMARY_KEY, PRIMARY_SYNC_ENABLED: 'true' };
let appData, store, primary;

// A stand-in for the primary app's function, following docs/primary-app-sync.md.
function fakePrimary() {
    const app = { records: {}, calls: [], failures: [], next: 1 };
    const same = { prospects: 'locationAddress', leads: 'prospectId', customers: 'phone' };
    app.add = (entity, record) => {
        const saved = { id: 'p' + app.next++, ...record };
        (app.records[entity] ||= []).push(saved);
        return saved;
    };
    app.fetch = async (url, options) => {
        const input = JSON.parse(options.body);
        app.calls.push({ url, ...input });
        const answer = (status, body) => new Response(JSON.stringify(body), { status });
        const failure = app.failures.shift();
        if (failure === 'network') { throw new TypeError('fetch failed'); }
        if (failure) { return answer(failure, { ok: false }); }
        if (options.headers['X-Integration-Key'] !== PRIMARY_KEY) { return answer(401, { ok: false, code: 'unauthorized' }); }
        const items = app.records[input.entity] || [];
        const found = items.find(item => item.id === input.id);
        if (input.action === 'read' && !input.id) { return answer(200, { ok: true, records: items.slice(input.offset, input.offset + input.limit) }); }
        if (input.action === 'create') {
            const known = items.find(item => item.externalId === input.data.externalId);
            if (known) { return answer(200, { ok: true, created: false, record: known }); }
            const field = same[input.entity];
            const match = items.find(item => field && item[field] === input.data[field]);
            if (match) { return answer(409, { ok: false, code: 'duplicate_record', details: { existingId: match.id } }); }
            return answer(201, { ok: true, created: true, record: app.add(input.entity, input.data) });
        }
        if (!found) { return answer(404, { ok: false, code: 'not_found' }); }
        if (input.action === 'update') { Object.assign(found, input.data); }
        return answer(200, { ok: true, record: found });
    };
    app.writes = () => app.calls.filter(call => call.action !== 'read');
    return app;
}

async function call(method, route, body, auth = 'Bearer ' + KEY) {
    const url = new URL('https://app.example/api/integration' + route);
    return handle({ method, route: url.pathname, query: url.searchParams, headers: { authorization: auth }, store,
        fetch: primary.fetch, limited: async () => false, readBody: async () => body || {} });
}
const sync = () => call('POST', '/sync');
const list = async entity => (await call('GET', '/' + entity)).body.records;
async function ready() {
    const { body } = await call('POST', '/sync/test', { write: true });
    assert.equal(body.syncAllowed, true, JSON.stringify(body.checks));
    primary.calls.length = 0;
}

beforeEach(() => {
    Object.assign(process.env, VARS);
    appData = { knocks: [], cards: [], cardActivity: [], notifications: [], devices: [{ deviceId: 'd1', rep: 'Ann',
        prospects: [
            { id: 'inquiry1', customerName: 'Sample', locationAddress: 'Sample house' },
            { id: 'inquiry9', customerName: 'App Person', locationAddress: '12 Oak St', phone: '513-555-0101', electricBills: ['secret'] }],
        leads: [{ id: 'inquiry9', prospectId: 'inquiry9', stage: 'RTS' }],
        customers: [{ id: 'cust1', name: 'Sample', phone: '513-555-0001', referrals: [{ id: 'r9' }] }, { id: 'cust99', name: 'Kim', phone: '513-555-0199' }] }] };
    store = fileStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'primary-')), 'data.json'), () => appData);
    primary = fakePrimary();
});
afterEach(() => Object.keys(VARS).forEach(name => delete process.env[name]));

test('nothing reaches the primary app without the key, the switch and a passed test', async () => {
    assert.equal((await call('POST', '/sync', {}, '')).status, 401);
    assert.equal((await call('POST', '/sync/test', { write: true }, 'Bearer wrong')).status, 401);
    assert.equal((await sync()).body.code, 'test_required');
    delete process.env.PRIMARY_SYNC_ENABLED;
    assert.equal((await sync()).body.code, 'sync_disabled');
    process.env.PRIMARY_APP_URL = 'http://primary.example';
    assert.equal((await sync()).body.code, 'not_configured');
    assert.equal(primary.calls.length, 0);
});

test('a read-only test writes nothing and does not open the gate', async () => {
    const { body } = await call('POST', '/sync/test');
    assert.equal(body.ok, true);
    assert.equal(primary.writes().length, 0);
    assert.equal((await sync()).body.code, 'test_required');
});

test('a new key or a failed test closes the gate again', async () => {
    await ready();
    process.env.PRIMARY_APP_INTEGRATION_KEY = PRIMARY_KEY + 'z';
    assert.equal((await sync()).body.code, 'test_required');
    assert.equal((await call('POST', '/sync/test')).body.ok, false);
    process.env.PRIMARY_APP_INTEGRATION_KEY = PRIMARY_KEY;
    assert.equal((await sync()).body.code, 'test_required');
});

test('sends own records with approved fields only, and nothing twice', async () => {
    await ready();
    assert.equal((await sync()).status, 200);
    const [sent] = primary.records.prospects;
    assert.deepEqual(sent, { id: sent.id, externalId: 'volt360:d1:inquiry9', customerName: 'App Person', locationAddress: '12 Oak St', phone: '513-555-0101' });
    assert.equal(primary.records.prospects.length, 1);
    assert.equal(primary.records.leads[0].prospectId, sent.id);
    assert.deepEqual(primary.records.customers.map(item => item.name), ['Integration Test (safe to delete)', 'Kim']);
    primary.calls.length = 0;
    await sync();
    assert.equal(primary.writes().length, 0);
    assert.equal((await list('prospects')).length, 1);
    assert.equal((await list('customers')).filter(item => item.source === 'integration').length, 0);
});

test('sends changes and cleared fields', async () => {
    await ready();
    await sync();
    const prospect = appData.devices[0].prospects[1];
    prospect.status = 'Appt set';
    delete prospect.phone;
    await sync();
    assert.equal(primary.records.prospects[0].status, 'Appt set');
    assert.equal(primary.records.prospects[0].phone, null);
});

test('receives records and changes, keeps their ids and never sends them back', async () => {
    const theirs = primary.add('prospects', { customerName: 'Dana', locationAddress: '5 Elm Ave', status: 'Follow up', email: 'd@x.co', ssn: 'no' });
    primary.add('leads', { prospectId: theirs.id, stage: 'RTS' });
    await ready();
    await sync();
    const [mine] = (await list('prospects')).filter(item => item.source === 'integration');
    assert.equal(mine.externalId, theirs.id);
    assert.equal(mine.ssn, undefined);
    assert.equal((await list('leads')).find(item => item.source === 'integration').prospectId, mine.id);
    Object.assign(theirs, { status: 'Appt set', email: null });
    primary.calls.length = 0;
    await sync();
    const updated = (await list('prospects')).find(item => item.id === mine.id);
    assert.deepEqual([updated.status, updated.email], ['Appt set', undefined]);
    assert.equal(primary.writes().length, 0);
});

test('a record both apps already have is linked, not duplicated or overwritten', async () => {
    const theirs = primary.add('prospects', { customerName: 'Their name', locationAddress: '12 Oak St' });
    await ready();
    await sync();
    await sync();
    assert.equal(primary.records.prospects.length, 1);
    assert.equal(theirs.customerName, 'Their name');
    const all = await list('prospects');
    assert.deepEqual(all.map(item => item.customerName), ['App Person']);
    assert.equal(primary.records.leads[0].prospectId, theirs.id);
});

test('a record that came from here is refused when the primary app pushes it back', async () => {
    const answer = await call('POST', '/prospects', { externalId: 'volt360:d1:inquiry9', customerName: 'X', locationAddress: 'Y' });
    assert.deepEqual([answer.status, answer.body.code], [409, 'circular_record']);
});

test('a lost link is restored without a second record', async () => {
    await ready();
    await sync();
    for (const { id, ...link } of await store.list('link')) { await store.put('link', id, { ...link, ours: false, remoteId: 'gone', key: '' }); }
    await sync();
    assert.equal(primary.records.prospects.length, 1);
    assert.equal(primary.records.customers.length, 2);
});

test('retries short outages, and a longer one stops the run and frees the lock', async () => {
    await ready();
    primary.failures = [503, 'network'];
    assert.equal((await sync()).status, 200);
    primary.failures = Array(3).fill(500);
    const down = await sync();
    assert.deepEqual([down.status, down.body.code], [502, 'primary_failed']);
    assert.equal((await sync()).status, 200);
});

test('one bad record does not stop the others', async () => {
    primary.add('prospects', { customerName: 'No address', locationAddress: '' });
    primary.add('prospects', { customerName: 'Odd status', locationAddress: '7 Fir Rd', status: 'Unknown' });
    const readable = primary.records.prospects.shift();
    await ready();
    primary.records.prospects.unshift(readable);
    const { body } = await sync();
    assert.equal(body.problems[0].result, 'invalid');
    assert.deepEqual(body.counts.prospects.received, { invalid: 1, created: 1 });
    const kept = (await list('prospects')).find(item => item.customerName === 'Odd status');
    assert.equal(kept.status, undefined);
});

test('only one sync runs at a time', async () => {
    await ready();
    const answers = await Promise.all([sync(), sync()]);
    assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
    assert.equal(primary.records.prospects.length, 1);
});

test('logs activity without customer data or keys', async () => {
    await ready();
    await sync();
    const text = JSON.stringify((await call('GET', '/logs?limit=200')).body.logs);
    assert.match(text, /"direction":"sent"/);
    for (const secret of ['App Person', '12 Oak', '555-01', KEY, PRIMARY_KEY]) { assert.equal(text.includes(secret), false, secret); }
    assert.equal(JSON.stringify((await call('GET', '/sync')).body).includes(PRIMARY_KEY), false);
});
