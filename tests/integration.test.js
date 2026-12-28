'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { handle, matches } = require('../server/integration-api');
const { fileStore } = require('../server/integration-store');
const schema = require('../server/integration-schema');

const KEY = 'test-integration-key-'.padEnd(40, 'x');
const appData = {
    knocks: [], cards: [], cardActivity: [], notifications: [],
    devices: [{ deviceId: 'd1', rep: 'Ann',
        prospects: [
            { id: 'inquiry1', locationAddress: 'Sample house' },
            { id: 'inquiry9-a', customerName: 'App Person', locationAddress: '12 Oak St.', electricBills: ['secret'], colour: 'c1' }
        ],
        leads: [{ id: 'inquiry9', prospectId: 'inquiry9-a', stage: 'RTS' }],
        customers: [{ id: 'cust99', name: 'Kim', phone: '(513) 555-0199', referrals: [{ id: 'ref99', contact: 'x@y.com' }] }] }]
};
const newStore = async () => fileStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'integration-')), 'data.json'), () => appData);
let store;

async function call(method, route, body, options = {}) {
    const url = new URL('https://app.example/api/integration' + route);
    return handle({
        method, route: url.pathname, query: url.searchParams, store: options.store || store,
        headers: { authorization: options.auth === undefined ? 'Bearer ' + KEY : options.auth },
        limited: async () => !!options.limited,
        readBody: async () => (typeof body === 'string' ? JSON.parse(body) : body)
    });
}
const prospect = (externalId, extra) => ({ externalId, customerName: 'Dana Fox', locationAddress: externalId + ' Elm Ave', ...extra });

beforeEach(async () => { process.env.INTEGRATION_API_KEY = KEY; store = await newStore(); });
afterEach(() => { delete process.env.INTEGRATION_API_KEY; });

test('only the integration key opens the API', async () => {
    for (const auth of ['', 'Bearer wrong', KEY, 'Bearer ' + KEY + 'x']) {
        const answer = await call('GET', '/prospects', undefined, { auth });
        assert.equal(answer.status, 401);
        assert.equal(answer.body.records, undefined);
    }
    assert.equal((await call('GET', '/prospects')).status, 200);
    assert.equal((await call('GET', '/prospects', undefined, { limited: true })).status, 429);
    process.env.INTEGRATION_API_KEY = 'short';
    assert.equal((await call('GET', '/prospects', undefined, { auth: 'Bearer short' })).status, 503);
    assert.equal(matches('/api/integrations'), false);
});

test('reads return approved entities and fields only, without samples', async () => {
    const { body } = await call('GET', '/prospects');
    assert.equal(body.total, 1);
    assert.deepEqual(body.records[0], { id: 'd1:inquiry9-a', source: 'app', editable: false, customerName: 'App Person', locationAddress: '12 Oak St.', rep: 'Ann' });
    assert.equal((await call('GET', '/leads')).body.records[0].prospectId, 'd1:inquiry9-a');
    assert.equal((await call('GET', '/prospects/' + encodeURIComponent('d1:inquiry9-a'))).body.record.customerName, 'App Person');
    assert.equal((await call('GET', '/customers')).body.records[0].referrals, undefined);
    for (const route of ['/notifications', '/cards', '/constructor', '/__proto__', '/prospects/a/b']) {
        assert.equal((await call('GET', route)).status, 404, route);
    }
    assert.equal((await call('GET', '/prospects?limit=9999')).status, 400);
    assert.equal((await call('POST', '/visits', {})).status, 405);
    assert.equal((await call('DELETE', '/prospects/x')).status, 405);
});

test('creates, reads back and updates a record', async () => {
    const made = await call('POST', '/prospects', prospect('v-1', { status: 'Follow up', phone: '513-555-0101' }));
    assert.equal(made.status, 201);
    const { id } = made.body.record;
    const updated = await call('PATCH', '/prospects/' + id, { status: 'Appt set', phone: null });
    assert.equal(updated.status, 200);
    const { record } = (await call('GET', '/prospects/' + id)).body;
    assert.equal(record.status, 'Appt set');
    assert.equal(record.phone, undefined);
    assert.equal(record.customerName, 'Dana Fox');
    assert.equal((await call('GET', '/prospects?externalId=v-1')).body.total, 1);
    const lead = { externalId: 'l-1', prospectId: id, qual: { roof: 'Good' }, consultation: { date: '2027-01-05', time: '09:30', type: 'Phone consultation' } };
    assert.equal((await call('POST', '/leads', lead)).status, 201);
    assert.equal((await call('POST', '/leads', { externalId: 'l-2', prospectId: 'nobody' })).status, 400);
});

test('refuses invalid payloads and names the fields', async () => {
    const bad = await call('POST', '/prospects', prospect('v-1', {
        email: 'nope', status: 'Sold!', lat: '39', concerns: ['Ghosts'], rep: 'Mallory', id: 'mine' }));
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body.details.map(item => item.field).sort(), ['concerns', 'email', 'id', 'lat', 'rep', 'status']);
    assert.equal((await call('POST', '/prospects', { customerName: 'No external id', locationAddress: 'x' })).body.details[0].field, 'externalId');
    assert.equal((await call('POST', '/prospects', [])).status, 400);
    assert.equal((await call('POST', '/prospects', '{bad')).body.code, 'invalid_json');
    const visit = { externalId: 'a-1', customerName: 'D', address: 'x', date: '2027-02-30', time: '25:00' };
    assert.deepEqual((await call('POST', '/appointments', visit)).body.details.map(item => item.field), ['date', 'time']);
    const { id } = (await call('POST', '/prospects', prospect('v-2'))).body.record;
    assert.equal((await call('PATCH', '/prospects/' + id, { customerName: null })).status, 400);
    assert.equal((await call('PATCH', '/prospects/' + id, {})).status, 400);
});

test('prevents duplicates, also when requests race', async () => {
    const first = await call('POST', '/prospects', prospect('v-1'));
    const again = await call('POST', '/prospects', prospect('v-1'));
    assert.deepEqual([again.status, again.body.created, again.body.record.id], [200, false, first.body.record.id]);
    assert.equal((await call('POST', '/prospects', prospect('v-1', { customerName: 'Other' }))).body.code, 'external_id_in_use');
    const same = await call('POST', '/prospects', prospect('v-2', { locationAddress: 'V-1  elm ave.' }));
    assert.equal(same.body.code, 'duplicate_record');
    assert.equal(same.body.details.existingId, first.body.record.id);
    // Records the app already holds count too.
    assert.equal((await call('POST', '/prospects', prospect('v-3', { locationAddress: '12 oak st' }))).body.details.source, 'app');
    assert.equal((await call('POST', '/customers', { externalId: 'c-1', name: 'Kim', phone: '+1 513 555 0199' })).status, 409);
    const other = (await call('POST', '/prospects', prospect('v-4'))).body.record;
    assert.equal((await call('PATCH', '/prospects/' + other.id, { locationAddress: 'v-1 Elm Ave' })).status, 409);

    const race = await Promise.all(Array.from({ length: 8 }, (_, i) => call('POST', '/prospects', prospect('race-' + i, { locationAddress: '1 Race Rd' }))));
    assert.deepEqual(race.map(answer => answer.status).sort(), [201, ...Array(7).fill(409)]);
    const retries = await Promise.all(Array.from({ length: 8 }, () => call('POST', '/prospects', prospect('retry'))));
    assert.deepEqual(retries.map(answer => answer.status).sort(), [...Array(7).fill(200), 201]);
});

test('updates to different fields at once both stick', async () => {
    const { id } = (await call('POST', '/prospects', prospect('v-1'))).body.record;
    await Promise.all([call('PATCH', '/prospects/' + id, { systemSize: '8 kW' }), call('PATCH', '/prospects/' + id, { status: 'DNS' })]);
    const { record } = (await call('GET', '/prospects/' + id)).body;
    assert.deepEqual([record.systemSize, record.status], ['8 kW', 'DNS']);
});

test('records owned by a device cannot be changed', async () => {
    const answer = await call('PATCH', '/prospects/' + encodeURIComponent('d1:inquiry9-a'), { status: 'DNS' });
    assert.deepEqual([answer.status, answer.body.code], [409, 'read_only_record']);
    assert.equal((await call('PATCH', '/prospects/unknown', { status: 'DNS' })).status, 404);
});

test('logs changes and failures without customer data', async () => {
    await call('POST', '/prospects', prospect('v-1', { phone: '513-555-0101' }));
    await call('POST', '/prospects', prospect('v-2', { hacked: 'x' }));
    await call('GET', '/prospects');
    await call('GET', '/prospects', undefined, { auth: 'Bearer wrong' });
    const { logs } = (await call('GET', '/logs')).body;
    assert.deepEqual(logs.map(entry => entry.code), ['validation_failed', 'ok']);
    assert.deepEqual(logs[1].fields.sort(), ['customerName', 'externalId', 'locationAddress', 'phone']);
    assert.doesNotMatch(JSON.stringify(logs), /Dana|555|Elm|test-integration-key|hacked/);
});

test('a storage failure answers without internal details', async () => {
    const broken = { ...store, list: async () => { throw new Error('password=hunter2'); } };
    const answer = await call('GET', '/prospects', undefined, { store: broken });
    assert.equal(answer.status, 503);
    assert.doesNotMatch(JSON.stringify(answer.body), /hunter2/);
});

test('allowed values match the app', () => {
    const bundle = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
    const names = list => [...bundle.split('const ' + list + ' = [')[1].split('];')[0].matchAll(/name: '([^']+)'/g)].map(match => match[1]);
    assert.deepEqual(schema.STATUSES, names('STATUS_TILES'));
    assert.deepEqual(schema.STAGES, names('PIPELINE_STAGES'));
});
