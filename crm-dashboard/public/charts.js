import { h } from './dom.js';
import { formatDay } from './ui.js';

// Horizontal bars with the number written out, so colour is never the only cue.
export function bars(rows) {
    const max = Math.max(1, ...rows.map(row => row.count));
    return h('ul', { className: 'bars' }, rows.map(row => h('li', null,
        h('span', { className: 'bar_label' }, row.label),
        h('span', { className: 'bar_track' }, h('i', { style: { width: row.count / max * 100 + '%', background: row.colour || 'var(--accent)' } })),
        h('b', null, row.count))));
}

export function columns(days) {
    const max = Math.max(1, ...days.map(day => day.count));
    const total = days.reduce((sum, day) => sum + day.count, 0);
    const width = 100 / days.length;
    return h('div', { className: 'columns' },
        h('span', { className: 'columns_max' }, max),
        h('svg', { viewBox: '0 0 100 40', preserveAspectRatio: 'none', role: 'img', 'aria-label': total + ' knocks in ' + days.length + ' days' },
            days.map((day, i) => h('rect', {
                x: i * width + width * 0.14, width: width * 0.72, y: 40 - day.count / max * 40, height: day.count / max * 40
            }, h('title', null, formatDay(day.day) + ': ' + day.count)))),
        h('div', { className: 'columns_axis' }, h('span', null, formatDay(days[0].day)), h('span', null, 'Today')));
}
