import { h } from './dom.js';
import { statusColour, toDate } from './stats.js';

const DATE = { day: 'numeric', month: 'short', year: 'numeric' };
export const formatDay = value => { const date = toDate(value); return date ? date.toLocaleDateString('en-US', DATE) : ''; };
export const formatMoment = value => {
    const date = toDate(value);
    return date ? date.toLocaleString('en-US', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
};
export const when = (day, time) => [formatDay(day), time].filter(Boolean).join(' at ');

export const badge = status => status && h('span', { className: 'badge' },
    h('i', { style: { background: statusColour(status) } }), status);
export const tag = (label, tone) => label && h('span', { className: 'tag ' + (tone || '') }, label);
export const empty = (title, detail) => h('div', { className: 'empty' }, h('strong', null, title), detail && h('p', null, detail));
export const card = (title, note, ...content) => h('section', { className: 'card' },
    h('header', null, h('h2', null, title), note && h('span', { className: 'note' }, note)), content);
export const pageHead = (title, detail, ...actions) => h('div', { className: 'page_head' },
    h('div', null, h('h1', null, title), detail && h('p', null, detail)), actions);

const digits = value => value.replace(/[^\d+]/g, '');
export const phoneLink = value => value && h('a', { href: 'tel:' + digits(value) }, value);
export const mailLink = value => value && h('a', { href: 'mailto:' + encodeURIComponent(value).replace('%40', '@') }, value);

// Label and value rows; empty values are left out.
export function facts(rows) {
    const shown = rows.filter(([, value]) => value);
    return shown.length ? h('dl', { className: 'facts' }, shown.map(([label, value]) => h('div', null, h('dt', null, label), h('dd', null, value)))) : null;
}
export const block = (title, ...content) => h('section', { className: 'block' }, h('h3', null, title), content);
