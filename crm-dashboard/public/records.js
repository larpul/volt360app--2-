// One description per list: its columns, its filter and what the detail panel shows.
import { h } from './dom.js';
import { dayKey } from './stats.js';
import { badge, block, facts, formatDay, formatMoment, mailLink, phoneLink, tag, when } from './ui.js';

const rows = (items, render) => h('ul', { className: 'entries' }, items.map(item => h('li', null, render(item))));
const entry = (title, detail) => [h('strong', null, title), detail && h('span', null, detail)];
const contact = item => [['Phone', phoneLink(item.phone)], ['Email', mailLink(item.email)], ['Address', item.address]];

function appointmentState(item) {
    if (item.done) { return 'Done'; }
    return item.date >= dayKey(new Date()) ? 'Upcoming' : 'Past, not marked done';
}
const STATE_TONES = { Done: 'good', Upcoming: 'info' };

export const RECORDS = {
    prospects: {
        title: 'Prospects', unnamed: 'Unnamed prospect',
        detail: 'Houses your reps have added to the map.',
        emptyText: 'Prospects show up here after a rep adds a house to the map.',
        filter: { label: 'Status', of: item => item.status },
        columns: [
            ['Address', item => item.address], ['Status', item => badge(item.status)], ['Phone', item => item.phone], ['Rep', item => item.rep]
        ],
        panel: item => [
            facts([['Status', badge(item.status)], ['Property', item.property !== item.name && item.property], ...contact(item), ['Pipeline stage', item.stage],
                ['System size', item.systemSize], ['Appointment', when(item.appointmentDate, item.appointmentTime)], ['Rep', item.rep]]),
            item.concerns.length > 0 && block('Potential concerns', h('div', { className: 'tags' }, item.concerns.map(name => tag(name)))),
            item.notes && block('Notes', h('p', null, item.notes)),
            item.decision && block('Decision', h('p', null, item.decision)),
            item.visits.length > 0 && block('Site visits', rows([...item.visits].reverse(), visit => entry(when(visit.date, visit.time),
                [visit.minutes !== null && visit.minutes + ' min', visit.status, visit.notes].filter(Boolean).join(' · '))))
        ]
    },
    leads: {
        title: 'Leads', unnamed: 'Unnamed lead',
        detail: 'Prospects being worked through the sales pipeline.',
        emptyText: 'Leads show up here after a rep works a prospect in Follow ups.',
        filter: { label: 'Stage', of: item => item.stage },
        columns: [
            ['Stage', item => tag(item.stage)], ['Consultation', item => when(item.consultation.date, item.consultation.time)],
            ['Credit', item => item.credit], ['Rep', item => item.rep]
        ],
        panel: item => [
            facts([['Stage', tag(item.stage)], ['Status', badge(item.status)], ...contact(item),
                ['Consultation', when(item.consultation.date, item.consultation.time)], ['Type', item.consultation.type], ['Rep', item.rep]]),
            block('Qualification', facts([['Homeowner', item.homeowner], ['Roof', item.roof], ['Utility', item.utility], ['Credit', item.credit]]) || h('p', null, 'Not filled in yet.')),
            item.activities.length > 0 && block('Sales activity', rows(item.activities, row => entry(row.text || row.type,
                [row.type, row.at.length > 10 ? formatMoment(row.at) : formatDay(row.at)].filter(Boolean).join(' · ')))),
            item.prospectUid && h('a', { className: 'button', href: '#/prospects/' + item.prospectUid }, 'Open prospect')
        ]
    },
    appointments: {
        title: 'Appointments', unnamed: 'Unnamed visit',
        detail: 'Visits planned on the Volt360 schedule.',
        emptyText: 'Appointments show up here after a rep adds a visit to the schedule.',
        filter: { label: 'State', of: appointmentState },
        sort: (a, b) => (b.date + b.time).localeCompare(a.date + a.time),
        columns: [
            ['When', item => when(item.date, item.time)], ['Address', item => item.address],
            ['State', item => tag(appointmentState(item), STATE_TONES[appointmentState(item)])], ['Rep', item => item.rep]
        ],
        panel: item => [
            facts([['State', tag(appointmentState(item), STATE_TONES[appointmentState(item)])], ['When', when(item.date, item.time)],
                ['Length', item.minutes !== null && item.minutes + ' min'], ['Address', item.address], ['Rep', item.rep]]),
            item.notes && block('Notes', h('p', null, item.notes))
        ]
    },
    customers: {
        title: 'Customers', unnamed: 'Unnamed customer',
        detail: 'Customers and the people they have referred.',
        emptyText: 'Customers show up here after one is added on the Referrals page.',
        filter: { label: 'Referrals', of: item => (item.referrals.length ? 'Has referrals' : 'No referrals yet') },
        columns: [
            ['Phone', item => item.phone], ['Referral code', item => item.code], ['Referrals', item => String(item.referrals.length)], ['Rep', item => item.rep]
        ],
        panel: item => [
            facts([['Phone', phoneLink(item.phone)], ['Referral code', item.code], ['Rep', item.rep]]),
            block('Referrals', item.referrals.length ? rows(item.referrals, row => [...entry(row.name || 'Unnamed',
                [row.contact, row.phone !== row.contact && row.phone, formatDay(row.date)].filter(Boolean).join(' · ')), tag(row.status)]) : h('p', null, 'None yet.'))
        ]
    }
};
