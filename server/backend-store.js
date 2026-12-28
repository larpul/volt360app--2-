'use strict';

const { neon } = require('@neondatabase/serverless');
const { createHash, randomBytes } = require('node:crypto');
const COOKIE = '__Host-volt360-card-owner';
const scope = process.env.VERCEL_ENV === 'production' ? 'production' : 'preview';
let sql;
let ready;
function db() {
    if (!process.env.DATABASE_URL) throw new Error('Database not configured');
    return sql || (sql = neon(process.env.DATABASE_URL));
}
function init() {
    if (!ready) ready = db().transaction([
        db()`SELECT pg_advisory_xact_lock(36000361)`,
        db()`CREATE TABLE IF NOT EXISTS volt360_backend_records (
            scope text NOT NULL, owner_hash text NOT NULL, kind text NOT NULL, id text NOT NULL,
            data jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY(scope, owner_hash, kind, id))`,
        db()`CREATE TABLE IF NOT EXISTS volt360_backend_files (
            scope text NOT NULL, owner_hash text NOT NULL, id text NOT NULL,
            name text NOT NULL, mime text NOT NULL, content text NOT NULL, is_public boolean NOT NULL DEFAULT false,
            at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(scope,id))`,
        db()`CREATE TABLE IF NOT EXISTS volt360_backend_limits (
            bucket text PRIMARY KEY, hits integer NOT NULL, expires_at timestamptz NOT NULL)`
    ]).catch(error => { ready = null; throw error; });
    return ready;
}
const hash = value => createHash('sha256').update(value).digest('hex');
function owner(req, res) {
    const cookie = String(req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='));
    let token = cookie?.slice(COOKIE.length + 1);
    if (!/^[a-f0-9]{64}$/.test(token || '')) {
        token = randomBytes(32).toString('hex');
        res.setHeader('Set-Cookie', COOKIE + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000');
    }
    return hash(token);
}
async function limit(req, category, maximum) {
    // Vercel supplies this header; never trust a client-supplied owner id for quotas.
    const network = req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
    const bucket = hash(scope + ':' + category + ':' + Math.floor(Date.now() / 60000) + ':' + network);
    const rows = await db()`INSERT INTO volt360_backend_limits VALUES(${bucket},1,now()+interval '2 minutes')
        ON CONFLICT(bucket) DO UPDATE SET hits=volt360_backend_limits.hits+1 RETURNING hits`;
    await db()`DELETE FROM volt360_backend_limits WHERE expires_at < now()`;
    return rows[0].hits > maximum;
}
async function list(ownerHash, kind) {
    const rows = await db()`SELECT id,data,at FROM volt360_backend_records
        WHERE scope=${scope} AND owner_hash=${ownerHash} AND kind=${kind}
        ORDER BY at DESC LIMIT 500`;
    return rows.map(row => ({...row.data,id:row.id}));
}
async function save(ownerHash, kind, id, data) {
    await db()`INSERT INTO volt360_backend_records(scope,owner_hash,kind,id,data)
        VALUES(${scope},${ownerHash},${kind},${id},${JSON.stringify(data)}::jsonb)
        ON CONFLICT(scope,owner_hash,kind,id) DO UPDATE SET data=excluded.data`;
    await db()`DELETE FROM volt360_backend_records WHERE scope=${scope} AND owner_hash=${ownerHash}
        AND kind=${kind} AND id NOT IN (SELECT id FROM volt360_backend_records
            WHERE scope=${scope} AND owner_hash=${ownerHash} AND kind=${kind} ORDER BY at DESC LIMIT 500)`;
}
async function markRead(ownerHash) {
    await db()`UPDATE volt360_backend_records SET data=jsonb_set(data,'{read}','true')
        WHERE scope=${scope} AND owner_hash=${ownerHash} AND kind='notification'`;
}
async function putFile(ownerHash, name, mime, buffer, isPublic = false) {
    // Bound the database footprint per browser; large media should use object storage.
    const rows = await db()`SELECT coalesce(sum(length(content)),0)::int AS bytes
        FROM volt360_backend_files WHERE scope=${scope} AND owner_hash=${ownerHash}`;
    if (rows[0].bytes + Math.ceil(buffer.length / 3) * 4 > 32 * 1024 * 1024) {
        throw Object.assign(new Error('Upload storage limit reached for this browser.'), {status:413});
    }
    const id = randomBytes(24).toString('hex');
    await db()`INSERT INTO volt360_backend_files(scope,owner_hash,id,name,mime,content,is_public)
        VALUES(${scope},${ownerHash},${id},${name},${mime},${buffer.toString('base64')},${isPublic})`;
    return {name,url:'/uploads/' + id,size:buffer.length};
}
async function getFile(ownerHash, id) {
    return (await db()`SELECT name,mime,content FROM volt360_backend_files
        WHERE scope=${scope} AND (owner_hash=${ownerHash} OR is_public=true) AND id=${id}`)[0];
}
// Everything the Voltage feed returns, across all browsers. Only call behind the feed's key.
async function exportAll() {
    const rows = await db()`SELECT owner_hash,kind,id,data FROM volt360_backend_records
        WHERE scope=${scope} AND kind IN ('device','knock','notification') ORDER BY at DESC`;
    const pick = kind => rows.filter(row => row.kind === kind);
    // The card API creates its tables on first use, so they may not exist yet.
    const exists = (await db()`SELECT to_regclass('volt360_card_events') IS NOT NULL AS ok`)[0].ok;
    const cards = exists ? await db()`SELECT id,data FROM volt360_cards WHERE scope=${scope}` : [];
    const events = exists ? await db()`SELECT card_id,type,at,data FROM volt360_card_events
        WHERE scope=${scope} ORDER BY at DESC` : [];
    return {
        devices: pick('device').map(row => ({...row.data,deviceId:row.owner_hash.slice(0,12)})),
        knocks: pick('knock').map(row => ({...row.data,id:row.id})),
        notifications: pick('notification').map(row => ({...row.data,id:row.id})),
        cards: cards.map(row => ({...row.data,id:row.id})),
        cardActivity: events.map(row => ({...row.data,cardId:row.card_id,type:row.type,at:row.at}))
    };
}
module.exports = { db, scope, init, owner, limit, list, save, markRead, putFile, getFile, exportAll };
