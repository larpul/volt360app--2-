'use strict';

// How records here match records in the primary app. This is the only file to edit when the
// primary app uses other names: change `remote` or the right-hand side of a field.
// `send` and `receive` are the approved directions; an entity that is not listed is never synced.
// Order matters: a lead points to a prospect, so prospects go first.

const { ENTITIES, validate, isObject, has } = require('./integration-schema');

const MAPPING = {
    prospects: {
        remote: 'prospects', send: true, receive: true,
        fields: {
            customerName: 'customerName', locationAddress: 'locationAddress', ownerName: 'ownerName', phone: 'phone',
            email: 'email', lat: 'lat', lng: 'lng', status: 'status', pipelineStage: 'pipelineStage', systemSize: 'systemSize',
            concerns: 'concerns', technicianNotes: 'technicianNotes', decisionReason: 'decisionReason'
        }
    },
    leads: {
        remote: 'leads', send: true, receive: true,
        fields: { prospectId: 'prospectId', stage: 'stage', qual: 'qual', consultation: 'consultation' }
    },
    appointments: {
        remote: 'appointments', send: true, receive: true,
        fields: {
            customerName: 'customerName', address: 'address', date: 'date', time: 'time', durationMin: 'durationMin',
            lat: 'lat', lng: 'lng', notes: 'notes', done: 'done'
        }
    },
    customers: {
        remote: 'customers', send: true, receive: true,
        fields: { name: 'name', phone: 'phone' }
    }
};

// The approved, valid fields of a record. A field that does not fit its rule is left out and
// named in `dropped`; when a required one is among them, `usable` is false.
function clean(entity, item) {
    const rules = ENTITIES[entity].write;
    const input = {};
    Object.entries(rules).forEach(([field, rule]) => {
        const value = item[field];
        input[field] = rule.type === 'object' && isObject(value)
            ? Object.fromEntries(Object.entries(value).filter(([key]) => has(rule.fields, key))) : value;
    });
    const { errors, values } = validate(rules, input, false);
    const dropped = [...new Set(errors.map(error => error.field.split('.')[0]))];
    dropped.forEach(field => delete values[field]);
    return { values, dropped, usable: !dropped.some(field => rules[field].required) };
}

const toRemote = (entity, values) => Object.fromEntries(Object.entries(MAPPING[entity].fields)
    .filter(([local]) => values[local] !== undefined).map(([local, remote]) => [remote, values[local]]));

const toLocal = (entity, record) => Object.fromEntries(Object.entries(MAPPING[entity].fields)
    .filter(([, remote]) => record[remote] !== undefined).map(([local, remote]) => [local, record[remote]]));

module.exports = { MAPPING, clean, toRemote, toLocal };
