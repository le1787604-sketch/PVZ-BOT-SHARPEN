import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { Database } from '../packages/database/index.js';
import { DurableQueue } from '../packages/queue/index.js';
import { AlertService } from '../packages/telegram/index.js';
import { ScanScheduler,StoreDiscoveryService } from '../packages/scanner/index.js';
import { config,sleep } from '../packages/shared/index.js';
import { createApp } from '../apps/api/server.js';
async function setup(){const client=new PGlite();const db=new Database(client);await db.migrate();return {db,client,queue:new DurableQueue(db)};}
async function product(db,id=1){return db.upsertProduct({lazada_product_id:String(id),normalized_url:`https://www.lazada.vn/products/p-i${id}.html`});}
test('durable queue priority, atomic claims, overdue recovery and dedupe',async()=>{const {db,client,queue}=await setup();try{for(let i=1;i<=4;i++){await product(db,i);await queue.enqueue('SCAN',i,5-i);}await queue.schedule();assert.equal(Number((await db.one('SELECT count(*) AS n FROM jobs')).n),4);const claims=await Promise.all([queue.claim(),queue.claim()]);assert.notEqual(claims[0].id,claims[1].id);assert.equal(claims[0].priority,1);assert.equal(claims[1].priority,2);await db.query("UPDATE jobs SET lease_until=now()-interval '1 minute' WHERE id=$1",[claims[0].id]);await queue.recover();assert.equal((await queue.claim()).id,claims[0].id);}finally{await client.close();}});
test('fingerprints reserved durably; changed price/new SKU alert; failure can retry',async()=>{const {db,client}=await setup();try{const p={...await product(db),name:'Phone',min_price:null,max_price:500};const alerts=new AlertService(db,{send:async()=>99});const v={id:'a',name:'A',price:400,url:'https://www.lazada.vn/products/p-i1.html'};assert.ok(await alerts.reserve(p,v,[v],1));assert.equal(await alerts.reserve(p,v,[v],1),undefined);assert.ok(await alerts.reserve(p,{...v,price:399},[v],1));assert.ok(await alerts.reserve(p,{...v,id:'b'},[v],1));await alerts.tick();assert.equal((await db.one("SELECT count(*) AS n FROM alerts WHERE status='SENT'")).n,1);alerts.telegram={send:async()=>{throw new Error('offline');}};await alerts.tick();assert.equal((await db.one("SELECT count(*) AS n FROM alerts WHERE status='RUNNING'")).n,0);assert.equal((await db.one("SELECT count(*) AS n FROM alerts WHERE status='PENDING'")).n,2);}finally{await client.close();}});
test('discovery yields by page, inherits targets, avoids duplicates, purges temporary data, never repeats',async()=>{
 const {db,client,queue}=await setup();
 try {
  await product(db,1);
  const s=await db.one("INSERT INTO store_discovery(store_url,store_id,store_name,keyword,min_price,max_price) VALUES('https://www.lazada.vn/shop/s/','8','Shop','phone',100,500) RETURNING id");
  let calls=0;
  const adapter={discoveryPage:async(store,page)=>{calls++;return {products:[{lazada_product_id:String(page),normalized_url:`https://www.lazada.vn/products/p-i${page}.html`,name:'Phone'}],hasMore:page===1};}};
  const discovery=new StoreDiscoveryService(db,queue,adapter);
  assert.equal(await discovery.page(s.id),true);assert.equal(await discovery.page(s.id),false);await discovery.page(s.id);assert.equal(calls,2);
  const audit=await db.one('SELECT * FROM store_discovery WHERE id=$1',[s.id]);
  assert.equal(audit.status,'COMPLETED');assert.equal(audit.found_count,2);assert.equal(audit.added_count,1);assert.equal(audit.duplicate_count,1);
  assert.equal(audit.store_url,null);assert.equal(audit.store_id,null);assert.equal((await db.one('SELECT count(*) AS n FROM store_discovery_items')).n,0);
  assert.equal((await db.one('SELECT max_price FROM products WHERE lazada_product_id=$1',['2'])).max_price,500);
  await queue.schedule();assert.equal((await db.one("SELECT count(*) AS n FROM jobs WHERE kind='DISCOVERY'")).n,0);
 } finally {await client.close();}
});
test('two active jobs maximum including while manual requests are handled',async()=>{const {db,client,queue}=await setup();const cfg=config({});let active=0,max=0;try{for(let i=1;i<=8;i++)await product(db,i);const worker={scan:async()=>{active++;max=Math.max(max,active);await sleep(50);active--;}};const guard={limit:2,pressure:false,sample(){},close(){}};const scheduler=new ScanScheduler(db,queue,worker,{},cfg,guard);await scheduler.tick();await scheduler.tick();assert.ok(active<=2);await Promise.all([...scheduler.tasks]);assert.equal(max,2);await scheduler.stop();}finally{await client.close();}});
test('real API authentication, async 202, validation, stores recover after insert-before-enqueue',async()=>{const {db,client,queue}=await setup();let server;try{const cfg={...config({}),adminToken:'test-secret'};const scheduler={status:()=>({workers:[],concurrency:2}),blocked:null};const app=createApp({db,cfg,scheduler,adapter:{stores:new Map(),session:{}},alerts:{}});server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;assert.equal((await fetch(base+'/api/products')).status,401);const login=await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:'test-secret'})});assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];const headers={'content-type':'application/json',cookie};assert.equal((await fetch(base+'/api/products',{method:'POST',headers,body:JSON.stringify({url:'https://www.lazada.vn/products/a-i55.html',max_price:500})})).status,202);assert.equal((await fetch(base+'/api/products',{method:'POST',headers,body:JSON.stringify({url:'http://evil.com'})})).status,422);await db.query("INSERT INTO store_discovery(store_url,store_id,store_name,keyword) VALUES('url','1','Shop','phone')");await queue.schedule();assert.equal((await db.one("SELECT count(*) AS n FROM jobs WHERE kind='DISCOVERY'")).n,1);}finally{if(server)await new Promise(r=>server.close(r));await client.close();}});
