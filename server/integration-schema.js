'use strict';

// What the integration API may read and write. A field that is not listed here is never
// returned, and a request that sends one is refused.

// The same lists as STATUS_TILES, PIPELINE_STAGES and the leads page's options in the app bundle.
const STATUSES = ['Not answered', 'Not interested (No pitch)', 'Not interested (pitch)', 'House for sale', 'Renters', 'DNS',
    'Follow up', 'Other', 'Appt set', 'Sat (sale)', 'Sat (credit fail)', 'Sat (follow up)', 'Sat (no sale)', 'Reschedule'];
const STAGES = ['Site survey pending', 'Approvals pending', 'Install ready', 'Install scheduled', 'PTO pending', 'RTS'];
const CONCERNS = ['Old Roof', 'HOA', 'Tree Shading', 'Credit Fail'];

const text = (max, extra) => ({ type: 'text', max, ...extra });
const oneOf = (values, extra) => ({ type: 'text', values, ...extra });
const number = (min, max, extra) => ({ type: 'number', min, max, ...extra });
const required = { required: true };
const EMAIL = { pattern: /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/, hint: 'an email address' };
const PHONE = { pattern: /^(?=(?:\D*\d){7,15}\D*$)[\d\s()+.-]+$/, hint: 'a phone number with 7 to 15 digits' };
const TIME = { pattern: /^([01]\d|2[0-3]):[0-5]\d$/, hint: 'a time as HH:MM' };
const DATE = { type: 'date' };

const words = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const digits = value => String(value || '').replace(/\D/g, '').slice(-10);

// `write` fields can be created and updated. `readOnly` fields are returned as well.
// `duplicateKey` is what makes two records the same one; an empty key matches nothing.
const ENTITIES = {
    prospects: {
        write: {
            customerName: text(120, required),
            locationAddress: text(300, required),
            ownerName: text(120),
            phone: text(40, PHONE),
            email: text(200, EMAIL),
            lat: number(-90, 90),
            lng: number(-180, 180),
            status: oneOf(STATUSES),
            pipelineStage: oneOf(STAGES),
            systemSize: text(80),
            concerns: { type: 'list', values: CONCERNS },
            technicianNotes: text(2000),
            decisionReason: text(1000)
        },
        readOnly: ['appointmentDate', 'appointmentTime', 'visitDate', 'visitMinutes', 'rep'],
        duplicateKey: item => words(item.locationAddress)
    },
    leads: {
        write: {
            prospectId: text(120, required),
            stage: oneOf(STAGES),
            qual: { type: 'object', fields: {
                homeowner: oneOf(['Owner', 'Renter', 'Unknown']),
                roof: oneOf(['Not assessed', 'New (0-5 yrs)', 'Good', 'Aging', 'Needs repair']),
                utility: oneOf(['Duke Energy', 'Other provider', 'Not captured']),
                credit: oneOf(['Not checked', 'Excellent', 'Good', 'Fair', 'Poor', 'Failed'])
            } },
            consultation: { type: 'object', fields: {
                date: { ...DATE, required: true },
                time: text(5, { ...TIME, required: true }),
                type: oneOf(['In-home consultation', 'Virtual consultation', 'Phone consultation'], required)
            } }
        },
        readOnly: ['activities', 'rep'],
        duplicateKey: item => String(item.prospectId || '')
    },
    appointments: {
        write: {
            customerName: text(120, required),
            address: text(300, required),
            date: { ...DATE, required: true },
            time: text(5, { ...TIME, required: true }),
            durationMin: number(5, 1440),
            lat: number(-90, 90),
            lng: number(-180, 180),
            notes: text(2000),
            done: { type: 'boolean' }
        },
        readOnly: ['rep'],
        duplicateKey: item => (words(item.address) ? [words(item.address), item.date, item.time].join('|') : '')
    },
    customers: {
        write: {
            name: text(120, required),
            phone: text(40, { ...PHONE, required: true })
        },
        readOnly: ['code', 'rep'],
        duplicateKey: item => digits(item.phone)
    },
    visits: { readOnly: ['customerName', 'locationAddress', 'lat', 'lng', 'checkInTime', 'visitDate', 'notes', 'rep'] },
    knocks: { readOnly: ['outcome', 'label', 'at', 'rep'] }
};

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function isDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) { return false; }
    const date = new Date(value + 'T00:00:00Z');
    return !isNaN(date) && date.toISOString().slice(0, 10) === value;
}

// Null when the value fits its rule, otherwise what was expected.
function mismatch(rule, value) {
    if (rule.values && rule.type === 'text') { return rule.values.includes(value) ? null : 'one of: ' + rule.values.join(', '); }
    if (rule.type === 'text') {
        if (typeof value !== 'string' || value.length > rule.max) { return 'text of at most ' + rule.max + ' characters'; }
        return !rule.pattern || rule.pattern.test(value) ? null : rule.hint;
    }
    if (rule.type === 'number') {
        return Number.isFinite(value) && value >= rule.min && value <= rule.max ? null : 'a number from ' + rule.min + ' to ' + rule.max;
    }
    if (rule.type === 'date') { return isDate(value) ? null : 'a date as YYYY-MM-DD'; }
    if (rule.type === 'boolean') { return typeof value === 'boolean' ? null : 'true or false'; }
    if (rule.type === 'list') {
        return Array.isArray(value) && value.length <= rule.values.length && value.every(item => rule.values.includes(item))
            ? null : 'a list of: ' + rule.values.join(', ');
    }
    return isObject(value) ? null : 'an object';
}

// Checks a payload against its rules. A partial payload (an update) may leave required fields
// out; null clears an optional field.
function validate(rules, input, partial, prefix = '') {
    const errors = [];
    const values = {};
    Object.keys(input).filter(key => !has(rules, key))
        .forEach(key => errors.push({ field: prefix + key.slice(0, 60), message: 'This field is not allowed.' }));
    Object.entries(rules).forEach(([key, rule]) => {
        const field = prefix + key;
        const value = typeof input[key] === 'string' ? input[key].trim() : input[key];
        if (value === undefined || value === null || value === '') {
            if (rule.required && !(partial && value === undefined)) { errors.push({ field, message: 'This field is required.' }); }
            else if (partial && value !== undefined) { values[key] = null; }
            return;
        }
        const expected = mismatch(rule, value);
        if (expected) { errors.push({ field, message: 'Must be ' + expected + '.' }); return; }
        if (rule.type === 'object') {
            const nested = validate(rule.fields, value, false, field + '.');
            errors.push(...nested.errors);
            values[key] = nested.values;
            return;
        }
        values[key] = rule.type === 'list' ? [...new Set(value)] : value;
    });
    return { errors, values };
}

// Only the approved fields of a stored record.
function pick(entity, item) {
    const fields = [...Object.keys(ENTITIES[entity].write || {}), ...ENTITIES[entity].readOnly];
    return Object.fromEntries(fields.filter(field => item[field] !== undefined && item[field] !== null).map(field => [field, item[field]]));
}

module.exports = { ENTITIES, STATUSES, STAGES, CONCERNS, validate, pick, isObject, has };
