'use strict';

// Where integration records live. On Vercel they are rows of the existing volt360_backend_records
// table under an owner no browser can have; the Docker service keeps them in a JSON file.
// Both refuse a second record with the same id or duplicate key in one atomic step.

const fs = require('fs');

const OWNER = 'integration';
const LOG = 'integration-log';
const LOGS_KEPT = 1000;
const LEASE_SECONDS = 120; // Longer than a sync can run, so only a crashed one is taken over.
const kindOf = entity => 'integration-' + entity;

function postgresStore({ db, scope, exportAll }) {
    // Writes to one entity queue behind this lock, so two requests cannot both pass the check.
    const lock = entity => db()`SELECT pg_advisory_xact_lock(hashtext(${scope + ':' + kindOf(entity)}))`;
    return {
        appData: exportAll,
        async list(entity) {
            const rows = await db()`SELECT id,data FROM volt360_backend_records
                WHERE scope=${scope} AND owner_hash=${OWNER} AND kind=${kindOf(entity)} ORDER BY at DESC, id`;
            return rows.map(row => ({ ...row.data, id: row.id }));
        },
        async insert(entity, { id, ...data }) {
            const results = await db().transaction([lock(entity), db()`
                INSERT INTO volt360_backend_records(scope,owner_hash,kind,id,data)
                SELECT ${scope}::text,${OWNER}::text,${kindOf(entity)}::text,${id}::text,${JSON.stringify(data)}::jsonb
                WHERE NOT EXISTS (SELECT 1 FROM volt360_backend_records
                    WHERE scope=${scope} AND owner_hash=${OWNER} AND kind=${kindOf(entity)}
                    AND data->>'duplicateKey'=${data.duplicateKey} AND data->>'duplicateKey'<>'')
                ON CONFLICT DO NOTHING RETURNING id`]);
            return results[1].length > 0;
        },
        // `changes` are merged into the stored fields, so two updates to different fields both stick.
        async update(entity, id, { changes, duplicateKey, updatedAt }) {
            const results = await db().transaction([lock(entity), db()`
                UPDATE volt360_backend_records SET data=data
                    || jsonb_build_object('fields',(data->'fields') || ${JSON.stringify(changes)}::jsonb)
                    || jsonb_build_object('duplicateKey',${duplicateKey}::text,'updatedAt',${updatedAt}::text)
                WHERE scope=${scope} AND owner_hash=${OWNER} AND kind=${kindOf(entity)} AND id=${id}
                AND NOT EXISTS (SELECT 1 FROM volt360_backend_records AS other
                    WHERE other.scope=${scope} AND other.owner_hash=${OWNER} AND other.kind=${kindOf(entity)} AND other.id<>${id}
                    AND other.data->>'duplicateKey'=${duplicateKey} AND other.data->>'duplicateKey'<>'')
                RETURNING id,data`]);
            const row = results[1][0];
            return row ? { ...row.data, id: row.id } : null;
        },
        async log({ id, ...entry }) {
            await db()`INSERT INTO volt360_backend_records(scope,owner_hash,kind,id,data)
                VALUES(${scope},${OWNER},${LOG},${id},${JSON.stringify(entry)}::jsonb)`;
            await db()`DELETE FROM volt360_backend_records WHERE scope=${scope} AND owner_hash=${OWNER} AND kind=${LOG}
                AND id IN (SELECT id FROM volt360_backend_records
                    WHERE scope=${scope} AND owner_hash=${OWNER} AND kind=${LOG} ORDER BY at DESC OFFSET ${LOGS_KEPT})`;
        },
        async logs(limit) {
            const rows = await db()`SELECT id,data FROM volt360_backend_records
                WHERE scope=${scope} AND owner_hash=${OWNER} AND kind=${LOG} ORDER BY at DESC LIMIT ${limit}`;
            return rows.map(row => ({ ...row.data, id: row.id }));
        },
        // Sync bookkeeping: `kind` is 'link' (which primary record belongs to which local one) or 'state'.
        async put(kind, id, data) {
            await db()`INSERT INTO volt360_backend_records(scope,owner_hash,kind,id,data)
                VALUES(${scope},${OWNER},${kindOf(kind)},${id},${JSON.stringify(data)}::jsonb)
                ON CONFLICT(scope,owner_hash,kind,id) DO UPDATE SET data=excluded.data, at=now()`;
        },
        // True for one caller at a time.
        async acquire(token) {
            const rows = await db()`INSERT INTO volt360_backend_records(scope,owner_hash,kind,id,data)
                VALUES(${scope},${OWNER},${kindOf('lease')},'sync',jsonb_build_object('token',${token}::text))
                ON CONFLICT(scope,owner_hash,kind,id) DO UPDATE SET data=excluded.data, at=now()
                WHERE volt360_backend_records.at < now() - make_interval(secs => ${LEASE_SECONDS}::int) RETURNING id`;
            return rows.length > 0;
        },
        async release(token) {
            await db()`DELETE FROM volt360_backend_records WHERE scope=${scope} AND owner_hash=${OWNER}
                AND kind=${kindOf('lease')} AND id='sync' AND data->>'token'=${token}`;
        }
    };
}

function fileStore(file, appData) {
    const read = () => {
        try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
        catch (error) {
            // Only a missing file is empty; a damaged one must not be overwritten.
            if (error.code === 'ENOENT') { return {}; }
            throw error;
        }
    };
    const write = data => {
        fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
        fs.renameSync(file + '.tmp', file);
    };
    const clash = (items, id, key) => items.some(item => item.id !== id && key && item.duplicateKey === key);
    return {
        appData: async () => appData(),
        list: async entity => read()[kindOf(entity)] || [],
        async insert(entity, record) {
            const data = read();
            const items = data[kindOf(entity)] || [];
            if (items.some(item => item.id === record.id) || clash(items, record.id, record.duplicateKey)) { return false; }
            write({ ...data, [kindOf(entity)]: [record, ...items] });
            return true;
        },
        async update(entity, id, { changes, ...rest }) {
            const data = read();
            const items = data[kindOf(entity)] || [];
            const record = items.find(item => item.id === id);
            if (!record || clash(items, id, rest.duplicateKey)) { return null; }
            Object.assign(record, rest, { fields: { ...record.fields, ...changes } });
            write(data);
            return record;
        },
        async log(entry) {
            const data = read();
            write({ ...data, [LOG]: [entry, ...(data[LOG] || [])].slice(0, LOGS_KEPT) });
        },
        logs: async limit => (read()[LOG] || []).slice(0, limit),
        async put(kind, id, value) {
            const data = read();
            const others = (data[kindOf(kind)] || []).filter(item => item.id !== id);
            write({ ...data, [kindOf(kind)]: [{ ...value, id }, ...others] });
        },
        async acquire(token) {
            const data = read();
            const lease = data[kindOf('lease')];
            if (lease && Date.now() - lease.at < LEASE_SECONDS * 1000) { return false; }
            write({ ...data, [kindOf('lease')]: { token, at: Date.now() } });
            return true;
        },
        async release(token) {
            const data = read();
            if (data[kindOf('lease')]?.token === token) { write({ ...data, [kindOf('lease')]: undefined }); }
        }
    };
}

module.exports = { postgresStore, fileStore };
