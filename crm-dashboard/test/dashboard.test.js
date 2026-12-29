'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../server');
const { feedAddress } = require('../lib/feed');
const { shape } = require('../lib/shape');

const PASSWORD = 'correct-horse-battery';
const KEY = 'feed-key-used-only-in-tests';
const DEVICE = 'device_secret';
const EXPORT = {
    ok: true, exportedAt: '2026-01-02T00:00:00.000Z',
    prospects: [{ id: 'inquiry9-x', deviceId: DEVICE, rep: 'Ann', ownerName: 'Pat Real', customerName: 'New inquiry', status: 'Appt set' }],
    leads: [{ id: 'inquiry9', prospectId: 'inquiry9-x', deviceId: DEVICE, stage: 'RTS', qual: { credit: 'Good' } }],
    appointments: [], customers: [], knocks: [],
    cardActivity: [{ at: '2026-01-01T00:00:00.000Z', name: 'Visitor', ip: '203.0.113.9', ua: 'SecretBrowser' }],
    notifications: [{ type: 'card_scan', title: 'copy' }, { type: 'lead_new', title: 'New lead', meta: { ip: '203.0.113.9' } }]
};

const listen = async (t, server) => {
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
};
const feedServer = (status = 200, body = EXPORT) => http.createServer((req, res) => {
    const allowed = req.url === '/api/export' && req.headers.authorization === 'Bearer ' + KEY;
    res.writeHead(allowed ? status : 401, { 'Content-Type': 'application/json', ...(status === 302 && { Location: 'https://example.com' }) });
    res.end(JSON.stringify(allowed ? body : { ok: false }));
});
const login = (base, password, client = '198.51.100.1') => fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': client }, body: JSON.stringify({ password })
});
const cookieOf = response => response.headers.get('set-cookie').split(';')[0];

test('no data without a password configured, even with a short one', async t => {
    for (const DASHBOARD_PASSWORD of [undefined, 'short']) {
        const base = await listen(t, createApp({ DASHBOARD_PASSWORD, VOLTAGE_API_KEY: KEY, DEMO_MODE: '1' }));
        assert.equal((await fetch(base + '/api/data')).status, 503);
        assert.equal((await login(base, DASHBOARD_PASSWORD || '')).status, 503);
    }
});

test('sign-in guards the data, and neither the key nor visitor details leave the server', async t => {
    const feed = await listen(t, feedServer());
    const base = await listen(t, createApp({ DASHBOARD_PASSWORD: PASSWORD, VOLTAGE_API_KEY: KEY, VOLT360_URL: feed }));
    assert.equal((await fetch(base + '/api/data')).status, 401);
    assert.equal((await login(base, 'wrong-password-here')).status, 401);
    const signedIn = await login(base, PASSWORD);
    const setCookie = signedIn.headers.get('set-cookie');
    ['HttpOnly', 'Secure', 'SameSite=Strict'].forEach(flag => assert.ok(setCookie.includes(flag), flag));

    const cookie = cookieOf(signedIn);
    const response = await fetch(base + '/api/data', { headers: { cookie } });
    const raw = await response.text();
    assert.equal(response.status, 200);
    [KEY, PASSWORD, DEVICE, '203.0.113.9', 'SecretBrowser'].forEach(secret => assert.ok(!raw.includes(secret), secret));
    const data = JSON.parse(raw);
    assert.equal(data.demo, false);
    assert.equal(data.prospects[0].name, 'Pat Real');
    assert.equal(data.leads[0].name, 'Pat Real');
    assert.equal(data.cardEvents[0].type, 'scan');
    assert.deepEqual(data.updates.map(item => item.title), ['New lead']);

    const [name, value] = cookie.split('=');
    const forged = name + '=' + (Number(value.split('.')[0]) + 1000) + '.' + value.split('.')[1];
    assert.equal((await fetch(base + '/api/data', { headers: { cookie: forged } })).status, 401);
    const changed = await listen(t, createApp({ DASHBOARD_PASSWORD: PASSWORD + '2', VOLTAGE_API_KEY: KEY, VOLT360_URL: feed }));
    assert.equal((await fetch(changed + '/api/data', { headers: { cookie } })).status, 401);
});

test('an expired session is refused', async t => {
    const base = await listen(t, createApp({ DASHBOARD_PASSWORD: PASSWORD, DEMO_MODE: '1' }));
    const cookie = cookieOf(await login(base, PASSWORD));
    assert.equal((await fetch(base + '/api/data', { headers: { cookie } })).status, 200);
    const realNow = Date.now;
    t.after(() => { Date.now = realNow; });
    Date.now = () => realNow() + 13 * 60 * 60 * 1000;
    assert.equal((await fetch(base + '/api/data', { headers: { cookie } })).status, 401);
});

test('five wrong passwords lock that client, and faked addresses hit a shared cap', async t => {
    const base = await listen(t, createApp({ DASHBOARD_PASSWORD: PASSWORD, DEMO_MODE: '1' }));
    for (let i = 0; i < 5; i += 1) { assert.equal((await login(base, 'wrong')).status, 401); }
    assert.equal((await login(base, PASSWORD)).status, 429);
    assert.equal((await login(base, PASSWORD, '198.51.100.2')).status, 200);
    for (let i = 0; i < 45; i += 1) { await login(base, 'wrong', '192.0.2.' + i); }
    assert.equal((await login(base, PASSWORD, '198.51.100.3')).status, 429);
});

test('feed problems come back as a clear message', async t => {
    const cases = [[401, 'refused the key'], [503, 'not ready'], [302, 'redirects'], [404, '404']];
    for (const [status, expected] of cases) {
        const feed = await listen(t, feedServer(status));
        const base = await listen(t, createApp({ DASHBOARD_PASSWORD: PASSWORD, VOLTAGE_API_KEY: KEY, VOLT360_URL: feed }));
        const response = await fetch(base + '/api/data', { headers: { cookie: cookieOf(await login(base, PASSWORD)) } });
        assert.equal(response.status, 424);
        assert.match((await response.json()).message, new RegExp(expected));
    }
    assert.equal(feedAddress('http://volt.example.com'), null);
    assert.equal(feedAddress(''), null);
    assert.equal(feedAddress('https://volt.example.com/any/path'), 'https://volt.example.com/api/export');
});

test('only files in public/ are served', async t => {
    const base = await listen(t, createApp({}));
    assert.equal((await fetch(base + '/')).status, 200);
    for (const path of ['/server.js', '/..%2fserver.js', '/%2e%2e/lib/auth.js', '/package.json']) {
        assert.equal((await fetch(base + path)).status, 404, path);
    }
    assert.equal((await fetch(base + '/%')).status, 400);
});

test('an empty or damaged feed becomes empty lists', () => {
    const data = shape({ prospects: null, leads: [null, 'x'], customers: [{}] });
    assert.deepEqual([data.prospects, data.leads, data.knocks], [[], [], []]);
    assert.deepEqual(data.customers[0].referrals, []);
});

test('the numbers', async () => {
    const stats = await import('../public/stats.js');
    assert.equal(stats.conversion([]), null);
    assert.deepEqual(stats.conversion([{ status: 'Appt set' }, { status: 'Sat (sale)' }, { status: 'DNS' }]), { converted: 2, total: 3, rate: 67 });
    const now = new Date(2026, 0, 10, 12);
    const knocks = [{ at: new Date(2026, 0, 10, 1).toISOString(), rep: 'Ann', outcome: 'appointment' },
        { at: new Date(2026, 0, 4, 0, 5).toISOString(), rep: 'ann' }, { at: new Date(2026, 0, 3, 23).toISOString(), rep: 'Bo' }, { at: 'bad' }];
    assert.equal(stats.knocksInRange(knocks, 7, now).length, 2);
    assert.deepEqual(stats.knocksPerDay(knocks, 7, now).map(day => day.count), [1, 0, 0, 0, 0, 0, 1]);
    assert.deepEqual(stats.leaderboard(knocks)[0], { rep: 'Ann', knocks: 2, appointments: 1 });
    assert.equal(stats.stageRows([{ stage: 'RTS' }, { stage: '' }]).length, 7);
});
