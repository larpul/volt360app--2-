'use strict';

const { neon } = require('@neondatabase/serverless');
const { randomBytes, createHash } = require('node:crypto');
const COOKIE = '__Host-volt360-card-owner';
const scope = process.env.VERCEL_ENV === 'production' ? 'production' : 'preview';
let database;
let initialized;
function db() {
    if (!database) database = neon(process.env.DATABASE_URL);
    return database;
}
function init() {
    if (!initialized) initialized = db().transaction([
        db()`SELECT pg_advisory_xact_lock(36000360)`,
        db()`CREATE TABLE IF NOT EXISTS volt360_cards (
            scope text NOT NULL, id text NOT NULL, owner_hash text NOT NULL,
            data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY(scope, id), UNIQUE(scope, owner_hash))`,
        db()`CREATE TABLE IF NOT EXISTS volt360_card_events (
            id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            scope text NOT NULL, card_id text NOT NULL, type text NOT NULL,
            at timestamptz NOT NULL DEFAULT now(), data jsonb NOT NULL)`,
        db()`CREATE INDEX IF NOT EXISTS volt360_events_card_time
            ON volt360_card_events(scope, card_id, at DESC)`,
        db()`CREATE TABLE IF NOT EXISTS volt360_card_limits (
            bucket text PRIMARY KEY, hits integer NOT NULL, expires_at timestamptz NOT NULL)`
    ]).catch(error => { initialized = null; throw error; });
    return initialized;
}
const hash = value => createHash('sha256').update(value).digest('hex');
const text = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : '';
function owner(req) {
    const cookie = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(COOKIE + '='));
    const value = cookie ? cookie.slice(COOKIE.length + 1) : '';
    return /^[a-f0-9]{64}$/.test(value) ? value : '';
}
function safeUrl(value, photo) {
    value = text(value, 500);
    if (photo && /^\/(?:assets|uploads)\//.test(value)) return value;
    try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : ''; }
    catch { return ''; }
}
function cardData(body) {
    return {
        name: text(body.name, 120), title: text(body.title, 120), phone: text(body.phone, 40),
        email: text(body.email, 200), company: text(body.company, 120), tagline: text(body.tagline, 120),
        website: safeUrl(body.website), photo: safeUrl(body.photo, true)
    };
}
async function body(req) {
    if (!/application\/json/i.test(req.headers['content-type'] || '')) {
        if (req.method === 'POST') return {};
        throw Object.assign(new Error('Use application/json.'), {status:415});
    }
    let value;
    if (req.body !== undefined) {
        const raw = typeof req.body === 'string' || Buffer.isBuffer(req.body) ? String(req.body) : JSON.stringify(req.body);
        if (Buffer.byteLength(raw) > 8192) throw Object.assign(new Error('Request too large.'), {status:413});
        value = JSON.parse(raw);
    } else {
        let raw = '';
        for await (const chunk of req) {
            raw += chunk;
            if (Buffer.byteLength(raw) > 8192) throw Object.assign(new Error('Request too large.'), {status:413});
        }
        value = raw ? JSON.parse(raw) : {};
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError('Invalid JSON.');
    return value;
}
async function limited(req, cardId) {
    const network = req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
    const minute = Math.floor(Date.now() / 60000);
    // No IP address is stored in the activity log; rotating buckets limit write abuse.
    const bucket = hash(scope + ':' + minute + ':' + network + ':' + (cardId || 'create'));
    const rows = await db()`INSERT INTO volt360_card_limits(bucket, hits, expires_at)
        VALUES (${bucket}, 1, now() + interval '2 minutes')
        ON CONFLICT(bucket) DO UPDATE SET hits = volt360_card_limits.hits + 1 RETURNING hits`;
    await db()`DELETE FROM volt360_card_limits WHERE expires_at < now()`;
    return rows[0].hits > (cardId ? 30 : 10);
}
function json(res, status, data) { res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(data)); }
function csvCell(value) {
    let cell = String(value || '');
    if (/^[\s]*[=+@\-]/.test(cell)) cell = "'" + cell;
    return '"' + cell.replace(/"/g, '""') + '"';
}
module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
        const url = new URL(req.url, 'https://' + req.headers.host);
        const route = String(req.query?.route || url.searchParams.get('route') ||
            (url.pathname.startsWith('/api/card/') ? url.pathname.slice('/api/card/'.length) : '')).replace(/^\/+|\/+$/g, '');
        const isWrite = ['PUT','POST'].includes(req.method);
        if (isWrite && (req.headers['sec-fetch-site'] === 'cross-site' ||
            (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))) {
            return json(res, 403, {ok:false, message:'Cross-site writes are not allowed.'});
        }
        if (!process.env.DATABASE_URL) return json(res, 503, {ok:false, message:'Card database is not configured.'});
        await init();
        let token = owner(req);
        let own = token ? (await db()`SELECT id, data FROM volt360_cards WHERE scope=${scope} AND owner_hash=${hash(token)}`)[0] : null;
        if (!route && req.method === 'GET') return json(res, 200, own ? {...own.data, id:own.id} : {name:''});
        if (!route && req.method === 'PUT') {
            const input = await body(req);
            const data = cardData(input);
            if (!data.name) return json(res, 400, {ok:false, message:'Enter your name first.'});
            if (input.id && input.id !== own?.id) return json(res, 403, {ok:false, message:'This browser does not own that card.'});
            if (await limited(req)) return json(res, 429, {ok:false, message:'Too many saves. Try again in a minute.'});
            if (!token) token = randomBytes(32).toString('hex');
            const id = own?.id || 'card_' + randomBytes(16).toString('hex');
            const saved = await db()`INSERT INTO volt360_cards(scope,id,owner_hash,data) VALUES(${scope},${id},${hash(token)},${JSON.stringify(data)}::jsonb)
                ON CONFLICT(scope,owner_hash) DO UPDATE SET data=excluded.data,updated_at=now() RETURNING id,data`;
            res.setHeader('Set-Cookie', COOKIE + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000');
            return json(res, 200, {ok:true, card:{...saved[0].data,id:saved[0].id}});
        }
        if (['scans','scans/export'].includes(route) && req.method === 'GET') {
            if (!own) return json(res, 200, {ok:true,total:0,shares:0,scans:[],needsCard:true});
            const exporting = route.endsWith('/export');
            const rows = await db()`SELECT type, at, data FROM volt360_card_events WHERE scope=${scope} AND card_id=${own.id} ORDER BY at DESC,id DESC LIMIT ${exporting ? 2147483647 : 50}`;
            const scans = rows.map(row => ({...row.data,type:row.type,at:row.at}));
            if (exporting) {
                res.setHeader('Content-Type','text/csv; charset=utf-8');
                res.setHeader('Content-Disposition','attachment; filename="card-activity.csv"');
                return res.end([['Timestamp','Event','Name','Phone','Location','User Agent','Method'], ...scans.map(s=>[s.at,s.type,s.name,s.phone,s.location,s.ua,s.method])].map(row=>row.map(csvCell).join(',')).join('\r\n'));
            }
            const totals = await db()`SELECT count(*)::int AS total,count(*) FILTER(WHERE type='share')::int AS shares FROM volt360_card_events WHERE scope=${scope} AND card_id=${own.id}`;
            return json(res, 200, {ok:true,...totals[0],scans});
        }
        const match = /^(public|scan|share|contact|book)\/(card_[a-f0-9]{32})$/.exec(route);
        if (match) {
            const [, action, id] = match;
            if (req.method !== (action === 'public' ? 'GET' : 'POST')) return json(res,405,{ok:false,message:'Method not allowed.'});
            const card = (await db()`SELECT data FROM volt360_cards WHERE scope=${scope} AND id=${id}`)[0];
            if (!card) return json(res,404,{ok:false,message:'Card not found.'});
            if (action === 'public') return json(res,200,{ok:true,...card.data});
            const input = await body(req);
            if (action === 'contact' && !text(input.phone,40)) return json(res,400,{ok:false,message:'Enter a phone number.'});
            if (action === 'book' && (!text(input.date,60) || !text(input.time,40) || !text(input.name,120))) return json(res,400,{ok:false,message:'Enter a name, date and time.'});
            if (await limited(req,id)) return json(res,429,{ok:false,message:'Too many requests. Try again in a minute.'});
            const event = {
                name:text(input.name,120),phone:text(input.phone,40),address:text(input.address),
                date:action === 'book' ? text(input.date,60) : '',time:action === 'book' ? text(input.time,40) : '',
                email:action === 'book' ? text(input.email,200) : '',
                method:text(input.method,40),ua:text(req.headers['user-agent']),
                location:[req.headers['x-vercel-ip-city'],req.headers['x-vercel-ip-country-region'],req.headers['x-vercel-ip-country']].filter(Boolean).map(v=>text(v,100)).join(', ')
            };
            await db()`INSERT INTO volt360_card_events(scope,card_id,type,data) VALUES(${scope},${id},${action},${JSON.stringify(event)}::jsonb)`;
            return json(res,200,action === 'scan' ? {ok:true,...card.data} : {ok:true});
        }
        return json(res,404,{ok:false,message:'Card endpoint not found.'});
    } catch (error) {
        const status = error.status || (error instanceof SyntaxError ? 400 : 503);
        if (status === 503) console.error('Card API database request failed', error.name);
        return json(res,status,{ok:false,message:status === 503 ? 'Card activity is temporarily unavailable. Please try again.' : error.message});
    }
};
