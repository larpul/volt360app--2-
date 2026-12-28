'use strict';

const { randomBytes } = require('node:crypto');
const path = require('node:path');
const store = require('../server/backend-store');
const legacy = require('../server/uploads-server');
const voltage = require('../server/voltage-feed');
const integration = require('../server/integration-api');
const { postgresStore } = require('../server/integration-store');
const MAX_UPLOAD = 3 * 1024 * 1024;
const TYPES = {'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.gif':'image/gif','.pdf':'application/pdf'};
function json(res, status, value) {
    res.statusCode = status;
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.end(JSON.stringify(value));
}
async function raw(req, max) {
    if (req.body !== undefined) {
        const result = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
        if (result.length > max) throw Object.assign(new Error('Request too large.'),{status:413});
        return result;
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
        length += chunk.length;
        if (length > max) throw Object.assign(new Error('Request too large.'),{status:413});
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}
async function body(req, max = 128 * 1024) {
    if (!/application\/json/i.test(req.headers['content-type'] || '')) throw Object.assign(new Error('Use application/json.'),{status:415});
    const value = JSON.parse((await raw(req, max)).toString() || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError('Invalid JSON.');
    return value;
}
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0,max) : '';
async function notify(owner, type, title, message, meta = {}) {
    const id = 'n_' + randomBytes(16).toString('hex');
    const item = {id,type,title,message,meta,at:new Date().toISOString(),read:false};
    await store.save(owner,'notification',id,item);
    return item;
}
module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    try {
        const url = new URL(req.url,'https://' + req.headers.host);
        const route = String(req.query?.path || url.searchParams.get('path') || url.pathname);
        const write = !['GET','HEAD'].includes(req.method);
        if (write && (req.headers['sec-fetch-site'] === 'cross-site' ||
            (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))) {
            return json(res,403,{ok:false,message:'Cross-site writes are not allowed.'});
        }
        // Called by another app's server with its own key, so it has no owner cookie either.
        if (integration.matches(route)) {
            const answer = await integration.handle({method:req.method,route,query:url.searchParams,headers:req.headers,store:postgresStore(store),
                readBody:max=>body(req,max),
                limited:async()=>{ await store.init(); return store.limit(req,'integration',120); }});
            return json(res,answer.status,answer.body);
        }
        await store.init();
        if (route === '/api/health' && req.method === 'GET') return json(res,200,{ok:true,database:'connected'});
        // Read by the Voltage app's server with a key, so it has no owner cookie.
        if (route === '/api/export' && req.method === 'GET') {
            if (await store.limit(req,'export',30)) return json(res,429,{ok:false,message:'Too many requests. Try again in a minute.'});
            const refusal = voltage.denied(req);
            return refusal ? json(res,refusal.status,refusal.body) : json(res,200,voltage.buildExport(await store.exportAll()));
        }
        const owner = store.owner(req,res);
        if (await store.limit(req,write ? 'write' : 'read',write ? 30 : 180)) return json(res,429,{ok:false,message:'Too many requests. Try again in a minute.'});
        if (['/api/chat','/api/bill/analyze','/api/solar/scan','/api/regrid/parcels'].includes(route) &&
            await store.limit(req,'external-service',5)) return json(res,429,{ok:false,message:'Service request limit reached. Try again in a minute.'});
        if (route.startsWith('/uploads/') && req.method === 'GET') {
            const id = route.slice('/uploads/'.length);
            if (!/^[a-f0-9]{48}$/.test(id)) return json(res,404,{ok:false,message:'File not found.'});
            const file = await store.getFile(owner,id);
            if (!file) return json(res,404,{ok:false,message:'File not found.'});
            res.setHeader('Content-Type',file.mime);
            return res.end(Buffer.from(file.content,'base64'));
        }
        if (['/api/uploads','/api/bill/analyze'].includes(route) && req.method === 'POST') {
            const buffer = await raw(req,MAX_UPLOAD);
            const name = path.basename(url.searchParams.get('name') || 'file').slice(0,200);
            const mime = TYPES[path.extname(name).toLowerCase()];
            if (!mime || !buffer.length) return json(res,400,{ok:false,message:'Upload a JPG, PNG, GIF, WebP or PDF file (up to 3 MB).'});
            const file = await store.putFile(owner,name,mime,buffer,route === '/api/uploads' && mime.startsWith('image/'));
            if (route === '/api/uploads') return json(res,200,file);
            return json(res,200,{file,...await legacy.analyzeBill(buffer,mime)});
        }
        if (route === '/api/sync' && req.method === 'POST') {
            const input = await body(req,voltage.MAX_SYNC_BYTES);
            await store.save(owner,'device','state',voltage.mergeDevice((await store.list(owner,'device'))[0],input));
            return json(res,200,{ok:true});
        }
        if (route === '/api/knocks') {
            if (req.method === 'POST') {
                const input = await body(req);
                const rep = text(input.rep,60);
                if (!rep) return json(res,400,{ok:false,message:'A rep name is required.'});
                const stamp = Date.parse(input.at);
                const at = Number.isFinite(stamp) && stamp <= Date.now() && stamp > Date.now()-70*86400000 ? new Date(stamp).toISOString() : new Date().toISOString();
                const id = text(input.id,60) || 'knock_' + randomBytes(16).toString('hex');
                await store.save(owner,'knock',id,{rep,outcome:text(input.outcome,40),at});
                await notify(owner,'knock','New door-knock logged',rep + ' logged a knock.');
            } else if (req.method !== 'GET') return json(res,405,{ok:false,message:'Method not allowed.'});
            const totals = new Map();
            for (const item of await store.list(owner,'knock')) {
                if (Date.parse(item.at) < Date.now()-7*86400000) continue;
                totals.set(item.rep,(totals.get(item.rep)||0)+1);
            }
            const reps = [...totals].map(([name,knocks])=>({name,knocks})).sort((a,b)=>b.knocks-a.knocks||a.name.localeCompare(b.name));
            return json(res,200,{ok:true,days:7,reps,total:reps.reduce((n,r)=>n+r.knocks,0)});
        }
        if (route === '/api/notifications') {
            if (req.method === 'POST') {
                const input = await body(req);
                const item = await notify(owner,text(input.type,40)||'activity',text(input.title,200)||'Notification',text(input.message,1000));
                return json(res,200,{ok:true,notification:item});
            }
            if (req.method === 'GET') {
                const items = await store.list(owner,'notification');
                return json(res,200,{items,unread:items.filter(n=>!n.read).length});
            }
        }
        if (route === '/api/notifications/read-all' && req.method === 'POST') {
            await store.markRead(owner);
            return json(res,200,{ok:true,unread:0});
        }
        // The compiled SPA's sign-in is a demo, not verified team authentication.
        // Do not expose shared calendars or enable arbitrary SMS/email sending.
        if (route === '/api/sms/status' && req.method === 'GET') return json(res,200,{configured:false});
        if (route === '/api/sms/send' && req.method === 'POST') return json(res,200,{ok:false,configured:false,code:'not_configured',message:'Texting requires verified team sign-in and Twilio configuration.'});
        if (route === '/api/calendar/status' && req.method === 'GET') return json(res,200,{connected:false,configured:false,reason:'Calendar access requires verified team sign-in.'});
        if (route === '/api/calendar/events' && req.method === 'GET') return json(res,200,{connected:false,events:[],reason:'Calendar access requires verified team sign-in.'});
        if (route === '/api/sheets/status' && req.method === 'GET') return json(res,200,{connected:false,url:''});
        const methods = {'/api/config':'GET','/api/solar/status':'GET','/api/solar/scan':'GET','/api/regrid/status':'GET','/api/regrid/parcels':'GET','/api/chat':'POST'};
        if (methods[route] === req.method) {
            if (req.method === 'POST') req.body = await body(req);
            req.url = route + url.search;
            return legacy.handler(req,res);
        }
        return json(res,404,{ok:false,message:'Backend endpoint not found.'});
    } catch (error) {
        const status = error.status || (error instanceof SyntaxError ? 400 : 503);
        if (status === 503) console.error('Backend request failed',error.name);
        return json(res,status,{ok:false,message:status === 503 ? 'Backend temporarily unavailable. Check the database configuration.' : error.message});
    }
};
