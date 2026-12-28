'use strict';

// The data feed the Voltage app reads. Each device sends its records to /api/sync;
// GET /api/export returns every device's records plus the server's own, behind a key.

const { createHash, timingSafeEqual } = require('crypto');

const MAX_SYNC_BYTES = 512 * 1024;
const MIN_KEY_LENGTH = 24;
const MAX_KEPT = 2000;

const list = value => (Array.isArray(value) ? value : [])
    .filter(item => item && typeof item === 'object' && !Array.isArray(item));
const byId = items => new Map(list(items).filter(item => item.id).map(item => [String(item.id), item]));
const digest = value => createHash('sha256').update(String(value)).digest();

// Null when the request may read the feed, otherwise the answer to send.
function denied(req) {
    const key = process.env.VOLTAGE_API_KEY || '';
    if (key.length < MIN_KEY_LENGTH) {
        return { status: 503, body: { ok: false, message: 'The Voltage feed needs a VOLTAGE_API_KEY of at least ' + MIN_KEY_LENGTH + ' characters.' } };
    }
    const sent = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    return timingSafeEqual(digest(sent), digest(key)) ? null
        : { status: 401, body: { ok: false, message: 'Missing or wrong key.' } };
}

// Prospects reset to their starting values on reload and knocks reset daily, so both are merged:
// an unedited prospect never replaces a stored one, and earlier knocks are kept.
function mergeDevice(previous, input) {
    const stored = previous || {};
    const prospects = byId(stored.prospects);
    list(input.prospects).forEach(({ edited, ...prospect }) => {
        if (prospect.id && (edited || !prospects.has(String(prospect.id)))) {
            prospects.set(String(prospect.id), prospect);
        }
    });
    const knocks = byId(stored.knocks);
    list(input.knocks).forEach(({ posted, ...knock }) => { if (knock.id) { knocks.set(String(knock.id), knock); } });
    return {
        rep: String(input.rep || '').trim().slice(0, 60),
        updatedAt: new Date().toISOString(),
        prospects: [...prospects.values()].slice(-MAX_KEPT),
        knocks: [...knocks.values()].slice(-MAX_KEPT),
        leads: list(input.leads),
        visits: list(input.visits),
        customers: list(input.customers),
        appointments: list(input.appointments)
    };
}

// `devices` is [{deviceId, ...mergeDevice()}]; every device record says where it came from.
function buildExport({ devices, knocks, cards, cardActivity, notifications }) {
    const collect = kind => devices.flatMap(device => list(device[kind])
        .map(item => ({ ...item, deviceId: device.deviceId, rep: item.rep || device.rep })));
    // A posted knock is held by the server and by its device; the device copy has the label.
    const allKnocks = byId(knocks);
    collect('knocks').forEach(knock => allKnocks.set(String(knock.id), { ...allKnocks.get(String(knock.id)), ...knock }));
    const data = {
        prospects: collect('prospects'),
        leads: collect('leads'),
        visits: collect('visits'),
        appointments: collect('appointments'),
        customers: collect('customers'),
        knocks: [...allKnocks.values()],
        cards: cards,
        cardActivity: cardActivity,
        notifications: notifications
    };
    return {
        ok: true,
        exportedAt: new Date().toISOString(),
        counts: Object.fromEntries(Object.entries(data).map(([name, items]) => [name, items.length])),
        devices: devices.map(({ deviceId, rep, updatedAt }) => ({ deviceId, rep, updatedAt })),
        ...data
    };
}

module.exports = { MAX_SYNC_BYTES, denied, mergeDevice, buildExport };
