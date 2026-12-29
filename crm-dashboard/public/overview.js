import { h } from './dom.js';
import { bars, columns } from './charts.js';
import { card, empty, pageHead } from './ui.js';
import { conversion, dayKey, knocksInRange, knocksPerDay, leaderboard, stageRows, statusRows } from './stats.js';

const RANGES = [7, 30, 90];
let range = 30;

const stat = (label, value, detail, href) => h(href ? 'a' : 'div', { className: 'stat', href },
    h('span', null, label), h('strong', null, value), h('small', null, detail));

export function overview(data, redraw) {
    const { prospects, leads, appointments, customers, knocks } = data;
    const rate = conversion(prospects);
    const today = dayKey(new Date());
    const upcoming = appointments.filter(item => !item.done && item.date >= today).length;
    const referrals = customers.reduce((sum, item) => sum + item.referrals.length, 0);
    const recent = knocksInRange(knocks, range);
    const reps = leaderboard(recent);
    const nothing = [prospects, leads, appointments, customers, knocks].every(items => !items.length);

    const rangePicker = h('div', { className: 'segmented', role: 'group', 'aria-label': 'Knocks period' }, RANGES.map(days =>
        h('button', { type: 'button', 'aria-pressed': String(days === range), onclick: () => { range = days; redraw(); } }, days + ' days')));

    return h('div', null,
        pageHead('Overview', 'Everything your team has recorded in Volt360.'),
        nothing && h('div', { className: 'notice' }, h('strong', null, 'No real records yet'),
            h('p', null, 'The dashboard is connected. Numbers appear here once a rep adds a prospect, logs a knock or books a visit in Volt360. The app’s built-in sample houses are left out on purpose.')),
        h('div', { className: 'stats' },
            stat('Prospects', prospects.length, 'houses on the map', '#/prospects'),
            stat('Leads', leads.length, 'in the sales pipeline', '#/leads'),
            stat('Appointments', appointments.length, upcoming + ' still to come', '#/appointments'),
            stat('Customers', customers.length, referrals + (referrals === 1 ? ' referral' : ' referrals'), '#/customers'),
            stat('Knocks', knocks.length, 'all recorded'),
            stat('Conversion rate', rate ? rate.rate + '%' : '—', rate ? rate.converted + ' of ' + rate.total + ' set or sold' : 'needs a prospect')),
        h('div', { className: 'grid' },
            card('Prospect status', null, prospects.length ? bars(statusRows(prospects)) : empty('No prospects yet', 'Statuses picked on the map show up here.')),
            card('Sales pipeline', 'leads per stage', leads.length ? bars(stageRows(leads)) : empty('No leads yet', 'Leads appear once a rep works one in Follow ups.'))),
        h('div', { className: 'section_head' }, h('h2', null, 'Door knocking'), rangePicker),
        h('div', { className: 'grid' },
            card('Knocks per day', recent.length + ' in ' + range + ' days', recent.length ? columns(knocksPerDay(recent, range)) : empty('No knocks in this period')),
            card('Rep leaderboard', 'by knocks', reps.length ? h('ol', { className: 'leaders' }, reps.slice(0, 10).map(row => h('li', null,
                h('span', { className: 'leader_name' }, row.rep),
                h('span', { className: 'note' }, row.appointments + ' appt'),
                h('b', null, row.knocks)))) : empty('Nobody to rank yet', 'Reps show up under the name they set in Follow ups.'))));
}
