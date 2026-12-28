'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
process.env.VERCEL = '1';
const storePath = require.resolve('../server/backend-store');
const realStore = require(storePath);
const records = new Map();
const files = new Map();
let throttled = false;
const ofKind = kind => [...records.values()].filter(x=>x.kind===kind);
const store = {
    init:async()=>{}, owner:realStore.owner, limit:async()=>throttled,
    list:async(owner,kind)=>[...records.values()].filter(x=>x.owner===owner&&x.kind===kind).map(x=>x.data).reverse(),
    save:async(owner,kind,id,data)=>records.set(owner+kind+id,{owner,kind,data:{...data,id}}),
    exportAll:async()=>({devices:ofKind('device').map(x=>({...x.data,deviceId:x.owner.slice(0,12)})),knocks:ofKind('knock').map(x=>x.data),notifications:[],cards:[],cardActivity:[]}),
    markRead:async(owner)=>{for(const x of records.values()) if(x.owner===owner&&x.kind==='notification') x.data.read=true;},
    putFile:async(owner,name,mime,buffer,isPublic)=>{
        const id = 'a'.repeat(48);
        files.set(id,{owner,name,mime,content:buffer.toString('base64'),isPublic});
        return {name,url:'/uploads/'+id,size:buffer.length};
    },
    getFile:async(owner,id)=>{const file=files.get(id); return file&&(file.owner===owner||file.isPublic)?file:null;}
};
require.cache[storePath].exports = store;
let backend = require('../api/backend');
async function call(route, options={}) {
    const req = Readable.from(options.raw ? [options.raw] : []);
    req.method=options.method||'GET'; req.url=route;
    req.headers={host:'preview.example',...options.headers};
    req.socket={remoteAddress:'127.0.0.1'};
    if(options.body!==undefined) {req.body=options.body; req.headers['content-type']='application/json';}
    let finish;
    const ended = new Promise(resolve=>finish=resolve);
    const res = {statusCode:200,headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},writeHead(code,headers){this.statusCode=code; for(const [k,v] of Object.entries(headers))this.setHeader(k,v);},end(data){this.data=data;finish();}};
    await backend(req,res); await ended;
    if(res.headers['content-type']?.includes('application/json')) res.json=JSON.parse(res.data);
    res.cookie=res.headers['set-cookie']?.split(';')[0];
    return res;
}
test('Vercel router preserves health, JSON and storage boundaries',async(t)=>{
    await t.test('database health is JSON',async()=>{
        const r=await call('/api/health'); assert.deepEqual(r.json,{ok:true,database:'connected'});
    });
    let cookie;
    await t.test('knocks persist, update without duplicates and survive module reload',async()=>{
        let r=await call('/api/knocks',{method:'POST',body:{id:'door-1',rep:'Preview rep',outcome:'no_answer'}});
        cookie=r.cookie; assert.match(cookie,/^__Host-volt360-card-owner=/); assert.equal(r.json.total,1);
        delete require.cache[require.resolve('../api/backend')]; backend=require('../api/backend');
        r=await call('/api/knocks',{method:'POST',headers:{cookie},body:{id:'door-1',rep:'Preview rep',outcome:'appointment'}});
        assert.equal(r.json.total,1);
        r=await call('/api/knocks',{headers:{cookie}}); assert.equal(r.json.reps[0].name,'Preview rep');
        assert.equal((await call('/api/knocks')).json.total,0);
    });
    await t.test('activity and read state are owner isolated',async()=>{
        await call('/api/notifications',{method:'POST',headers:{cookie},body:{title:'Saved lead',message:'Preview only'}});
        let r=await call('/api/notifications',{headers:{cookie}}); assert.ok(r.json.unread>0);
        assert.equal((await call('/api/notifications')).json.unread,0);
        await call('/api/notifications/read-all',{method:'POST',headers:{cookie}});
        assert.equal((await call('/api/notifications',{headers:{cookie}})).json.unread,0);
    });
    await t.test('uploads are durable, bills private, card images shareable',async()=>{
        const r=await call('/api/uploads?name=bill.pdf',{method:'POST',headers:{cookie},raw:Buffer.from('%PDF-test')});
        assert.equal(r.json.size,9);
        assert.equal((await call(r.json.url,{headers:{cookie}})).statusCode,200);
        assert.equal((await call(r.json.url)).statusCode,404);
        const photo=await call('/api/uploads?name=avatar.png',{method:'POST',headers:{cookie},raw:Buffer.from('image')});
        assert.equal((await call(photo.json.url)).statusCode,200);
        assert.equal((await call('/api/uploads?name=script.html',{method:'POST',raw:Buffer.from('<script>')})).statusCode,400);
        assert.equal((await call('/api/uploads?name=large.pdf',{method:'POST',raw:Buffer.alloc(3*1024*1024+1)})).statusCode,413);
    });
    await t.test('provider routes report missing credentials instead of returning HTML',async()=>{
        assert.deepEqual((await call('/api/solar/status')).json,{solarConfigured:false,aiConfigured:false});
        assert.equal((await call('/api/regrid/status')).json.configured,false);
        assert.equal((await call('/api/chat',{method:'POST',body:{messages:[{role:'user',text:'Hello'}]}})).json.code,'not_configured');
        assert.equal((await call('/api/sms/status')).json.configured,false);
        assert.equal((await call('/api/calendar/events')).json.connected,false);
    });
    await t.test('Voltage feed needs its key and keeps edits and past knocks',async()=>{
        const key='k'.repeat(32), auth={authorization:'Bearer '+key};
        assert.equal((await call('/api/export',{headers:auth})).statusCode,503);
        process.env.VOLTAGE_API_KEY=key;
        assert.equal((await call('/api/export')).statusCode,401);
        assert.equal((await call('/api/export',{headers:{authorization:'Bearer wrong'}})).statusCode,401);
        const sync=body=>call('/api/sync',{method:'POST',headers:{cookie},body});
        await sync({rep:'Ann',prospects:[{id:'inquiry9-a',status:'Renters',edited:true}],knocks:[{id:'door-1',label:'Renters'},{id:'k1'}]});
        await sync({rep:'Ann',prospects:[{id:'inquiry9-a',status:'DNS',edited:false},{id:'inquiry10-a',status:'DNS'}],knocks:[{id:'k2'}]});
        const r=await call('/api/export',{headers:auth});
        delete process.env.VOLTAGE_API_KEY;
        assert.equal(r.cookie,undefined);
        assert.deepEqual(r.json.prospects.map(p=>p.status),['Renters','DNS']);
        assert.equal(r.json.prospects[0].rep,'Ann');
        assert.deepEqual(r.json.knocks.map(k=>k.id).sort(),['door-1','k1','k2']);
        assert.equal(r.json.knocks.find(k=>k.id==='door-1').outcome,'appointment');
    });
    await t.test('Voltage feed leaves out the built-in samples and keeps real records',async()=>{
        const {buildExport}=require('../server/voltage-feed');
        const ids=(...names)=>names.map(id=>({id}));
        const feed=buildExport({knocks:[],cards:[],cardActivity:[],notifications:[],devices:[{deviceId:'d1',rep:'Ann',
            prospects:ids('inquiry1','inquiry8','inquiry9-a','inquiry12-a'),
            leads:ids('inquiry3','inquiry9'),
            visits:ids('inquiry2','inquiry10'),
            appointments:ids('visit_inquiry1','visit_inquiry9','1767000000000'),
            customers:[{id:'cust1',referrals:ids('ref1','ref2')},{id:'cust2',referrals:ids('ref3','ref1767000000000')},{id:'cust1767000000000',referrals:[]}]}]});
        const kept=kind=>feed[kind].map(item=>item.id);
        assert.deepEqual(kept('prospects'),['inquiry9-a','inquiry12-a']);
        assert.deepEqual(kept('leads'),['inquiry9']);
        assert.deepEqual(kept('visits'),['inquiry10']);
        assert.deepEqual(kept('appointments'),['visit_inquiry9','1767000000000']);
        assert.deepEqual(kept('customers'),['cust2','cust1767000000000']);
        assert.deepEqual(feed.customers[0].referrals.map(row=>row.id),['ref1767000000000']);
        assert.equal(feed.counts.prospects,2);
    });
    await t.test('integration API answers by key, without an owner cookie, and refuses browsers',async()=>{
        const missing=await call('/api/integration/prospects');
        assert.equal(missing.statusCode,503);
        assert.equal(missing.cookie,undefined);
        process.env.INTEGRATION_API_KEY='k'.repeat(40);
        const headers={authorization:'Bearer '+'k'.repeat(40)};
        assert.equal((await call('/api/integration/prospects')).statusCode,401);
        assert.equal((await call('/api/integration',{headers})).json.entities.visits.actions.join(),'read');
        assert.equal((await call('/api/integration/prospects',{method:'POST',headers:{...headers,origin:'https://other.example'},body:{}})).statusCode,403);
        assert.equal((await call('/api/integration/prospects',{method:'POST',headers,raw:'x'})).statusCode,415);
        delete process.env.INTEGRATION_API_KEY;
    });
    await t.test('reject cross-site writes, malformed JSON, unknown APIs and throttled requests',async()=>{
        assert.equal((await call('/api/knocks',{method:'POST',headers:{origin:'https://other.example'},body:{rep:'bad'}})).statusCode,403);
        assert.equal((await call('/api/knocks',{method:'POST',body:'{bad'})).statusCode,400);
        assert.equal((await call('/api/unknown')).statusCode,404);
        throttled=true; assert.equal((await call('/api/knocks')).statusCode,429); throttled=false;
    });
});
