'use strict';

// Keeps only what the pages show. Visitors' network addresses, browser details, photos and
// device ids in the feed are dropped here and never reach the browser.

const { createHash } = require('crypto');

const list = value => (Array.isArray(value) ? value : []).filter(item => item && typeof item === 'object');
const text = value => (value === null || value === undefined || typeof value === 'object' ? '' : String(value).trim());
const number = value => (value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);
// Two phones can use the same record id, so a page id is made from both.
const uid = (...parts) => createHash('sha256').update(parts.map(text).join('|')).digest('hex').slice(0, 16);

// Prospects saved without a name start out as blank or "New inquiry" in the app.
const nameOf = (...names) => names.map(text).find(name => name && name !== 'New inquiry') || '';
const placeOf = value => (text(value) === 'Location not set' ? '' : text(value));

const prospect = item => ({
    uid: uid(item.deviceId, item.id),
    name: nameOf(item.ownerName, item.customerName),
    property: nameOf(item.customerName),
    phone: text(item.phone),
    email: text(item.email),
    address: placeOf(item.locationAddress),
    status: text(item.status),
    stage: text(item.pipelineStage),
    systemSize: text(item.systemSize),
    concerns: (Array.isArray(item.concerns) ? item.concerns : []).map(text).filter(Boolean),
    notes: text(item.technicianNotes),
    decision: text(item.decisionReason),
    appointmentDate: text(item.appointmentDate),
    appointmentTime: text(item.appointmentTime),
    visits: list(item.visits).map(visit => ({
        date: text(visit.date), time: text(visit.time), minutes: number(visit.minutes), status: text(visit.status), notes: text(visit.notes)
    })),
    rep: text(item.rep)
});

function lead(item, owner = {}) {
    const consultation = item.consultation || {};
    const qual = item.qual || {};
    return {
        uid: uid(item.deviceId, item.id),
        name: owner.name || '',
        phone: owner.phone || '',
        email: owner.email || '',
        address: owner.address || '',
        status: owner.status || '',
        prospectUid: owner.uid || '',
        stage: text(item.stage),
        homeowner: text(qual.homeowner),
        roof: text(qual.roof),
        utility: text(qual.utility),
        credit: text(qual.credit),
        consultation: { date: text(consultation.date), time: text(consultation.time), type: text(consultation.type) },
        activities: list(item.activities).map(entry => ({ type: text(entry.type), text: text(entry.text), at: text(entry.at) })),
        rep: text(item.rep)
    };
}

const appointment = item => ({
    uid: uid(item.deviceId, item.id),
    name: nameOf(item.customerName),
    address: placeOf(item.address),
    date: text(item.date),
    time: text(item.time),
    minutes: number(item.durationMin),
    notes: text(item.notes),
    done: item.done === true,
    rep: text(item.rep)
});

const customer = item => ({
    uid: uid(item.deviceId, item.id),
    name: nameOf(item.name),
    phone: text(item.phone),
    code: text(item.code),
    referrals: list(item.referrals).map(row => ({
        name: text(row.name), contact: text(row.contact), phone: text(row.phone), date: text(row.date), status: text(row.status)
    })),
    rep: text(item.rep)
});

const knock = item => ({ outcome: text(item.outcome), label: text(item.label), at: text(item.at), rep: text(item.rep) });

const cardEvent = item => ({
    // The older backend stores a scan without a type.
    type: text(item.type) || 'scan',
    at: text(item.at),
    name: text(item.name),
    phone: text(item.phone),
    email: text(item.email),
    address: text(item.address),
    location: text(item.location),
    date: text(item.date),
    time: text(item.time)
});

// Card events and knocks have their own records, so their alert copies are left out.
const isOtherUpdate = item => !/^(card_|knock)/.test(text(item.type));
const update = item => ({ type: text(item.type), title: text(item.title), message: text(item.message), at: text(item.at) });

function shape(feed) {
    const prospects = list(feed.prospects);
    const owners = new Map(prospects.map(item => [uid(item.deviceId, item.id), prospect(item)]));
    return {
        exportedAt: text(feed.exportedAt),
        prospects: [...owners.values()],
        leads: list(feed.leads).map(item => lead(item, owners.get(uid(item.deviceId, item.prospectId || item.id)))),
        appointments: list(feed.appointments).map(appointment),
        customers: list(feed.customers).map(customer),
        knocks: list(feed.knocks).map(knock),
        cardEvents: list(feed.cardActivity).map(cardEvent),
        updates: list(feed.notifications).filter(isOtherUpdate).map(update)
    };
}

module.exports = { shape };
