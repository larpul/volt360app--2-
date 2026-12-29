import { h } from './dom.js';
import { toDate } from './stats.js';
import { empty, formatMoment, pageHead, phoneLink, when } from './ui.js';

const OUTCOMES = {
    no_answer: 'No answer', not_interested: 'Not interested', interested: 'Interested / qualified lead',
    follow_up: 'Follow-up requested', appointment: 'Appointment booked', do_not_knock: 'Do not knock again'
};
const CARD = {
    scan: ['Card scans', who => who + ' scanned the business card'],
    share: ['Card shares', who => who + ' shared the business card'],
    contact: ['Callbacks', who => who + ' asked for a callback'],
    booking: ['Bookings', who => who + ' asked to book a meeting']
};
const GROUPS = ['Card scans', 'Card shares', 'Callbacks', 'Bookings', 'Knocks', 'Updates'];
const LIMIT = 100;
let chosen = '';

function collect(data) {
    const cards = data.cardEvents.map(item => {
        const [group, title] = CARD[item.type] || ['Updates', who => who + ' used the business card'];
        return { group, at: item.at, title: title(item.name || 'Someone'),
            detail: [phoneLink(item.phone), item.email, when(item.date, item.time) || item.date, item.address, item.location] };
    });
    const knocks = data.knocks.map(item => ({ group: 'Knocks', at: item.at,
        title: (item.rep || 'A rep') + ' knocked a door', detail: [item.label || OUTCOMES[item.outcome] || item.outcome] }));
    const updates = data.updates.map(item => ({ group: 'Updates', at: item.at, title: item.title || 'Update', detail: [item.message] }));
    return [...cards, ...knocks, ...updates]
        .sort((a, b) => (toDate(b.at)?.getTime() || 0) - (toDate(a.at)?.getTime() || 0));
}

export function activityPage(data, redraw) {
    const all = collect(data);
    const found = all.filter(item => !chosen || item.group === chosen);
    const chip = (label, value, total) => h('button', { type: 'button', 'aria-pressed': String(chosen === value), onclick: () => { chosen = value; redraw(); } },
        label, h('b', null, total));
    return h('div', null,
        pageHead('Activity', 'Business card activity, knocks and updates, newest first.'),
        h('div', { className: 'chips', role: 'group', 'aria-label': 'Activity type' }, chip('All', '', all.length),
            GROUPS.map(name => chip(name, name, all.filter(item => item.group === name).length))),
        h('section', { className: 'card' }, found.length ? h('ul', { className: 'feed' }, found.slice(0, LIMIT).map(item => h('li', null,
            h('div', null, h('strong', null, item.title),
                h('p', null, item.detail.filter(Boolean).flatMap((part, i) => (i ? [' · ', part] : [part])))),
            h('time', { datetime: item.at }, formatMoment(item.at)))))
            : empty(all.length ? 'Nothing of this type yet' : 'No activity yet', 'Card scans, shares, callbacks and knocks show up here as they happen.'),
        found.length > LIMIT && h('p', { className: 'note' }, 'Showing the newest ' + LIMIT + ' of ' + found.length + '.')));
}
