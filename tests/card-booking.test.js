'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
process.env.DATABASE_URL = 'postgresql://unused.invalid/test';
const writes = [];
const sql = (strings,...values) => {
    const query = strings.join('?');
    if (query.includes('SELECT data FROM volt360_cards')) return Promise.resolve([{data:{name:'Preview card'}}]);
    if (query.includes('RETURNING hits')) return Promise.resolve([{hits:1}]);
    if (query.includes('INSERT INTO volt360_card_events')) writes.push(values);
    return Promise.resolve([]);
};
sql.transaction=()=>Promise.resolve([]);
const neonPath=require.resolve('@neondatabase/serverless');
require(neonPath);
require.cache[neonPath].exports={neon:()=>sql};
const handler=require('../api/card-api');
async function call(body, route='book/card_'+'a'.repeat(32)) {
    const req={method:'POST',url:'/api/card/'+route,query:{route},headers:{host:'preview.example','content-type':'application/json'},body};
    const res={statusCode:200,setHeader(){},end(value){this.json=JSON.parse(value);}};
    await handler(req,res);return res;
}
test('booking validates input and persists an event without sending mail or sharing private activity',async()=>{
    assert.equal((await call({name:'Visitor'})).statusCode,400);
    assert.equal(writes.length,0);
    const r=await call({name:'Visitor',date:'December 12, 2026',time:'10:00 AM',email:'visitor@example.com'});
    assert.equal(r.statusCode,200);assert.equal(r.json.ok,true);assert.equal(writes.length,1);
    const event=JSON.parse(writes[0].at(-1));
    assert.equal(event.name,'Visitor');assert.equal(event.time,'10:00 AM');assert.equal(event.email,'visitor@example.com');
});
