import { h } from './dom.js';
import { RECORDS } from './records.js';
import { matches, tally } from './stats.js';
import { empty, pageHead } from './ui.js';

const PAGE = 50;
const byName = (a, b) => (a.name || '\uffff').localeCompare(b.name || '\uffff');

export function listPage(kind, items) {
    const spec = RECORDS[kind];
    if (!items.length) {
        return h('div', null, pageHead(spec.title, spec.detail), h('section', { className: 'card' }, empty('No ' + kind + ' yet', spec.emptyText)));
    }
    const sorted = [...items].sort(spec.sort || byName);
    const tagged = sorted.map(item => ({ item, group: spec.filter.of(item) || 'Not set' }));
    const results = h('div');
    const count = h('p', { className: 'note', role: 'status' });
    let shown = PAGE;

    const search = h('input', { type: 'search', placeholder: 'Search name, address, phone or rep', 'aria-label': 'Search ' + kind, oninput: () => { shown = PAGE; draw(); } });
    const filter = h('select', { 'aria-label': 'Filter by ' + spec.filter.label.toLowerCase(), onchange: () => { shown = PAGE; draw(); } },
        h('option', { value: '' }, spec.filter.label + ': all'),
        [...tally(tagged, 'group')].map(([name, total]) => h('option', { value: name }, name + ' (' + total + ')')));

    const open = uid => { location.hash = '#/' + kind + '/' + uid; };
    const row = ({ item }) => h('tr', { onclick: event => { if (!event.target.closest('a')) { open(item.uid); } } },
        h('td', { className: 'row_name' }, h('a', { href: '#/' + kind + '/' + item.uid }, item.name || spec.unnamed)),
        spec.columns.map(([label, render]) => {
            const value = render(item);
            return h('td', { 'data-label': label, className: value ? null : 'blank' }, value || '—');
        }));

    function draw() {
        const found = tagged.filter(entry => (!filter.value || entry.group === filter.value) && matches(entry.item, search.value));
        count.textContent = found.length === items.length ? items.length + ' in total' : found.length + ' of ' + items.length;
        results.replaceChildren(found.length ? h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Name'), spec.columns.map(([label]) => h('th', null, label)))),
            h('tbody', null, found.slice(0, shown).map(row))) : empty('Nothing matches', 'Try another search or filter.'));
        if (found.length > shown) {
            results.append(h('button', { type: 'button', className: 'button more', onclick: () => { shown += PAGE; draw(); } }, 'Show more'));
        }
    }
    draw();
    return h('div', null, pageHead(spec.title, spec.detail),
        h('div', { className: 'tools' }, search, filter, count), h('section', { className: 'card table_card' }, results));
}

// Opens over the list; closing it goes back to the list's own address.
export function detailPanel(kind, item) {
    const spec = RECORDS[kind];
    const close = () => { location.hash = '#/' + kind; };
    const dialog = h('dialog', { className: 'panel', 'aria-labelledby': 'panel_title', oncancel: event => { event.preventDefault(); close(); },
        onclick: event => { if (event.target === dialog) { close(); } } },
    h('div', { className: 'panel_body' },
        h('header', null, h('h2', { id: 'panel_title' }, item ? item.name || spec.unnamed : 'Record not found'),
            h('button', { type: 'button', className: 'close', 'aria-label': 'Close', onclick: close }, '×')),
        item ? spec.panel(item) : h('p', null, 'It may have been removed in Volt360.')));
    return dialog;
}
