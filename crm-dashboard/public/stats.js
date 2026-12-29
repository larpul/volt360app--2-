// The dashboard's numbers. No page code here, so the tests can run it directly.

// The same lists and order the Volt360 app uses.
export const STATUSES = [
    ['Not answered', '#35c8e4'], ['Not interested (No pitch)', '#ff8a00'], ['Not interested (pitch)', '#f0519e'],
    ['House for sale', '#ff1010'], ['Renters', '#56c000'], ['DNS', '#efc000'], ['Follow up', '#9b1fc0'], ['Other', '#1670d0'],
    ['Appt set', '#2b2b2b'], ['Sat (sale)', '#2cbe8c'], ['Sat (credit fail)', '#8a8cf0'], ['Sat (follow up)', '#f49a98'],
    ['Sat (no sale)', '#b4b4b4'], ['Reschedule', '#0b6b00']
];
export const STAGES = ['Site survey pending', 'Approvals pending', 'Install ready', 'Install scheduled', 'PTO pending', 'RTS'];
const CONVERTED = ['Appt set', 'Sat (sale)'];
const NO_REP = 'No name set';

export const statusColour = name => (STATUSES.find(([status]) => status === name) || ['', '#9a96a3'])[1];

// A plain date ("2026-01-31") is that day where the reader is, not midnight UTC.
export function toDate(value) {
    const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00' : value);
    return value && !Number.isNaN(date.getTime()) ? date : null;
}

export function dayKey(date) {
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

export function tally(items, field) {
    const counts = new Map();
    items.forEach(item => counts.set(item[field] || 'Not set', (counts.get(item[field] || 'Not set') || 0) + 1));
    return counts;
}

// Null, not zero, when there is nobody to convert yet.
export function conversion(prospects) {
    if (!prospects.length) { return null; }
    const converted = prospects.filter(item => CONVERTED.includes(item.status)).length;
    return { converted, total: prospects.length, rate: Math.round(converted / prospects.length * 100) };
}

export const statusRows = prospects => [...tally(prospects, 'status')]
    .map(([label, count]) => ({ label, count, colour: statusColour(label) }))
    .sort((a, b) => b.count - a.count);

// Every stage in order, empty ones too, then any stage name the app has not used before.
export function stageRows(leads) {
    const counts = tally(leads, 'stage');
    const others = [...counts.keys()].filter(name => !STAGES.includes(name));
    return [...STAGES, ...others].map(label => ({ label, count: counts.get(label) || 0 }));
}

export function knocksInRange(knocks, days, now = new Date()) {
    const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
    return knocks.filter(knock => { const at = toDate(knock.at); return at && at >= first; });
}

export function knocksPerDay(knocks, days, now = new Date()) {
    const counts = new Map(Array.from({ length: days }, (_, i) =>
        [dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1 + i)), 0]));
    knocks.forEach(knock => {
        const at = toDate(knock.at);
        const key = at && dayKey(at);
        if (counts.has(key)) { counts.set(key, counts.get(key) + 1); }
    });
    return [...counts].map(([day, count]) => ({ day, count }));
}

// "Ann" and "ann" are one rep.
export function leaderboard(knocks) {
    const reps = new Map();
    knocks.forEach(({ rep, outcome }) => {
        const key = (rep || NO_REP).toLowerCase();
        const row = reps.get(key) || { rep: rep || NO_REP, knocks: 0, appointments: 0 };
        row.knocks += 1;
        if (outcome === 'appointment') { row.appointments += 1; }
        reps.set(key, row);
    });
    return [...reps.values()].sort((a, b) => b.knocks - a.knocks || a.rep.localeCompare(b.rep));
}

export function matches(item, query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const content = [item.name, item.property, item.phone, item.email, item.address, item.rep, item.code].join(' ').toLowerCase();
    return words.every(word => content.includes(word));
}
