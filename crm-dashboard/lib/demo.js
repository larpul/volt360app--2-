'use strict';

// Invented records for DEMO_MODE=1, in the feed's own format. Never mixed with real data.

const DAY_MS = 24 * 60 * 60 * 1000;
const NAMES = ['Avery Sample', 'Blake Example', 'Casey Demo', 'Devon Sample', 'Emery Example', 'Finley Demo', 'Gray Sample',
    'Harper Example', 'Indigo Demo', 'Jules Sample', 'Kai Example', 'Logan Demo', 'Morgan Sample', 'Noel Example'];
const REPS = ['Demo Rep One', 'Demo Rep Two', 'Demo Rep Three'];
const STATUSES = ['Appt set', 'Follow up', 'Not answered', 'Sat (sale)', 'Not interested (pitch)', 'Not answered', 'Appt set',
    'Renters', 'Sat (follow up)', 'Follow up', 'Sat (sale)', 'Not interested (No pitch)', 'Reschedule', 'Sat (credit fail)'];
const STAGES = ['Site survey pending', 'Approvals pending', 'Install ready', 'Install scheduled', 'PTO pending', 'RTS'];
const OUTCOMES = ['no_answer', 'no_answer', 'not_interested', 'follow_up', 'appointment', 'no_answer', 'interested', 'do_not_knock'];

const ago = days => new Date(Date.now() - days * DAY_MS).toISOString();
const day = offset => ago(-offset).slice(0, 10);
const pick = (items, index) => items[index % items.length];

function demoExport() {
    const deviceId = 'demo';
    const prospects = NAMES.map((name, i) => ({
        deviceId, id: 'demo-' + i, rep: pick(REPS, i), ownerName: name, customerName: name.split(' ')[0] + ' residence',
        phone: '+1 555-01' + String(10 + i), email: name.toLowerCase().replace(' ', '.') + '@example.com',
        locationAddress: (100 + i * 12) + ' Demo Street, Sampletown', status: STATUSES[i], pipelineStage: pick(STAGES, i * 5),
        systemSize: i % 3 ? '' : (6 + i / 2) + ' kW', concerns: i % 4 ? [] : ['Tree Shading'], technicianNotes: 'Invented note for the demo.',
        visits: i % 3 ? [] : [{ date: day(-i - 1), time: '10:30', minutes: 25, status: STATUSES[i], notes: '' }]
    }));
    return {
        exportedAt: new Date().toISOString(),
        prospects,
        leads: prospects.filter((_, i) => i % 2 === 0).map((item, i) => ({
            deviceId, id: item.id, prospectId: item.id, rep: item.rep, stage: pick(STAGES, i),
            qual: { homeowner: 'Owner', roof: 'Good', utility: 'Other provider', credit: pick(['Good', 'Not checked', 'Excellent'], i) },
            consultation: { date: day(i + 1), time: '14:00', type: 'In-home consultation' },
            activities: [{ type: 'Call', text: 'Demo call', at: ago(i + 1) }]
        })),
        appointments: NAMES.slice(0, 7).map((name, i) => ({
            deviceId, id: 'demo-visit-' + i, rep: pick(REPS, i), customerName: name, address: (100 + i * 12) + ' Demo Street, Sampletown',
            date: day(i - 2), time: pick(['09:00', '11:30', '15:00'], i), durationMin: 60, notes: '', done: i < 2
        })),
        customers: NAMES.slice(3, 8).map((name, i) => ({
            deviceId, id: 'demo-customer-' + i, rep: pick(REPS, i), name, phone: '+1 555-01' + (40 + i), code: 'DEMO-' + (100 + i),
            referrals: i % 2 ? [] : [{ name: 'Referred ' + pick(NAMES, i + 8), contact: 'referral@example.com', date: day(-i - 3), status: pick(['Pending', 'Approved', 'Paid'], i) }]
        })),
        knocks: Array.from({ length: 96 }, (_, i) => ({ id: 'demo-knock-' + i, outcome: pick(OUTCOMES, i * 3), at: ago((i * i % 29) + i % 5 / 10), rep: pick(REPS, i % 7) })),
        cardActivity: ['scan', 'scan', 'share', 'contact', 'booking', 'scan'].map((type, i) => ({
            type, at: ago(i * 1.4 + 0.1), name: type === 'share' ? '' : pick(NAMES, i + 5), phone: type === 'contact' ? '+1 555-0190' : '',
            location: 'Sampletown', date: type === 'booking' ? day(3) : '', time: type === 'booking' ? '10:00' : ''
        })),
        notifications: [{ type: 'lead_new', title: 'New lead', message: 'Invented lead for the demo.', at: ago(0.5) }]
    };
}

module.exports = { demoExport };
