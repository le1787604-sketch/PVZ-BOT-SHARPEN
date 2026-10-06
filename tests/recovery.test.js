import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { Database } from '../packages/database/index.js';
import { DurableQueue } from '../packages/queue/index.js';
import { ScanScheduler,ScanWorker,StoreDiscoveryService } from '../packages/scanner/index.js';
import { AlertService,TelegramService } from '../packages/telegram/index.js';
import { createApp } from '../apps/api/server.js';
import { decryptCookie } from '../packages/lazada/index.js';
import { config,AppError,productEditSchema } from '../packages/shared/index.js';
async function setup(){const client=new PGlite();const db=new Database(client);await db.migrate();return {db,client,queue:new DurableQueue(db)};}
const add=(db,id='1',url=`https://www.lazada.vn/products/product-i${id}.html`)=>db.upsertProduct({lazada_product_id:id,normalized_url:url,max_price:500});
const guard=()=>({limit:1,pressure:false,sample(){},close(){}});
test('upsert handles either unique identity without overwriting existing targets',async()=>{
 const {db,client}=await setup();try{
 const p=await add(db);assert.equal((await add(db,'1','https://www.lazada.vn/products/other-i1.html')).id,p.id);
 assert.equal((await add(db,'99','https://www.lazada.vn/products/product-i1.html')).id,p.id);
 assert.equal(Number((await db.one('SELECT count(*) AS n FROM products')).n),1);
 assert.equal(Number((await db.product(p.id)).max_price),500);
 }finally{await client.close();}
});
test('lost lease prevents stale scan alerts, final writes, completion and retry',async()=>{
 const {db,client,queue}=await setup();try{
 const p=await add(db);await queue.enqueue('SCAN',p.id);const old=await queue.claim();
 const adapter={async *scan(){await db.query("UPDATE jobs SET lease_until=now()-interval '1 minute' WHERE id=$1",[old.id]);await queue.recover();await queue.claim();yield {id:'sku',name:'SKU',price:400,url:'https://www.lazada.vn/products/product-i1.html'};}};
 const worker=new ScanWorker(db,adapter,new AlertService(db,{}),config({}));
 await assert.rejects(worker.scan(p.id,{run:fn=>queue.withLease(old,fn)}),e=>e.code==='LEASE_LOST');
 await assert.rejects(queue.finish(old),e=>e.code==='LEASE_LOST');await assert.rejects(queue.retry(old),e=>e.code==='LEASE_LOST');
 assert.equal(Number((await db.one('SELECT count(*) AS n FROM alerts')).n),0);
 assert.equal((await db.product(p.id)).status,'ACTIVE');assert.equal((await db.one('SELECT last_scan_at FROM products WHERE id=$1',[p.id])).last_scan_at,null);
 }finally{await client.close();}
});
test('blocking persists through restart and resume releases product and job immediately',async()=>{
 const {db,client,queue}=await setup();let scheduler;try{
 const p=await add(db);let calls=0;const worker={scan:async()=>{calls++;if(calls===1)throw new AppError('BLOCKED','Verify');}};
 scheduler=new ScanScheduler(db,queue,worker,{},config({}),guard());await scheduler.tick();await Promise.all([...scheduler.tasks]);
 assert.equal((await db.product(p.id)).status,'BLOCKED');assert.equal(calls,1);await scheduler.tick();assert.equal(calls,1);
 await scheduler.stop();scheduler=new ScanScheduler(db,queue,worker,{},config({}),guard());await scheduler.tick();assert.equal(calls,1);
 await scheduler.resume();await scheduler.tick();await Promise.all([...scheduler.tasks]);assert.equal(calls,2);assert.equal((await db.product(p.id)).status,'ACTIVE');
 }finally{await scheduler?.stop();await client.close();}
});
test('discovery terminal errors purge temporary ledger; blocked errors preserve resumable page',async()=>{
 const {db,client,queue}=await setup();let scheduler;try{
 const p=await add(db);const s=await db.one("INSERT INTO store_discovery(store_url,store_id,store_name,keyword,page) VALUES('https://www.lazada.vn/shop/s/','8','Shop','phone',2) RETURNING id");
 await db.query('INSERT INTO store_discovery_items(discovery_id,product_id,was_added) VALUES($1,$2,false)',[s.id,p.id]);
 let code='BLOCKED';const discovery={page:async()=>{throw new AppError(code,'Fail');}};
 scheduler=new ScanScheduler(db,queue,{scan:async()=>{}},discovery,config({}),guard());await queue.enqueue('DISCOVERY',s.id,1);await scheduler.tick();await Promise.all([...scheduler.tasks]);
 assert.equal((await db.one('SELECT page FROM store_discovery WHERE id=$1',[s.id])).page,2);assert.equal(Number((await db.one('SELECT count(*) AS n FROM store_discovery_items')).n),1);
 code='INCOMPLETE_DISCOVERY';await scheduler.resume();await scheduler.tick();await Promise.all([...scheduler.tasks]);
 assert.equal((await db.one('SELECT status FROM store_discovery WHERE id=$1',[s.id])).status,'FAILED');assert.equal(Number((await db.one('SELECT count(*) AS n FROM store_discovery_items')).n),0);
 }finally{await scheduler?.stop();await client.close();}
});
test('changed discovery page size fails before importing additional products',async()=>{
 const {db,client,queue}=await setup();try{
 const s=await db.one("INSERT INTO store_discovery(store_url,store_id,store_name,keyword) VALUES('https://www.lazada.vn/shop/s/','8','Shop','phone') RETURNING id");
 const adapter={discoveryPage:async(_,page)=>({products:[],hasMore:true,pageSize:page===1?40:20,total:100})};
 const discovery=new StoreDiscoveryService(db,queue,adapter);await discovery.page(s.id);await assert.rejects(discovery.page(s.id),e=>e.code==='INCOMPLETE_DISCOVERY');
 assert.equal((await db.one('SELECT page FROM store_discovery WHERE id=$1',[s.id])).page,2);
 }finally{await client.close();}
});
test('expired alert lease recovers same fingerprint without losing notification',async()=>{
 const {db,client,queue}=await setup();try{
 const p=await add(db);const v={id:'a',name:'A',price:400,url:'https://www.lazada.vn/products/product-i1.html'};let sends=0;
 const service=new AlertService(db,{send:async()=>{sends++;return 55;}});const alert=await service.reserve(p,v,[v],0);
 await db.query("UPDATE alerts SET status='RUNNING',lease_token='dead',lease_until=now()-interval '1 minute' WHERE id=$1",[alert.id]);
 await queue.recover();await service.tick();assert.equal(sends,1);assert.equal((await db.one('SELECT status FROM alerts WHERE id=$1',[alert.id])).status,'SENT');assert.equal(await service.reserve(p,v,[v],0),undefined);
 }finally{await client.close();}
});
test('editing product keeps price bound validation',()=>{assert.throws(()=>productEditSchema.parse({min_price:500,max_price:100}));assert.equal(productEditSchema.parse({max_price:0}).max_price,0);});
test('Telegram pairing encrypts token, accepts only nonce-matched private chat and sends test on explicit request',async()=>{
 const {db,client}=await setup();let server;const originalKey=process.env.ENCRYPTION_KEY;process.env.ENCRYPTION_KEY='ab'.repeat(32);
 try{
 let messages=[],sends=0;const token='123456:'+ 'a'.repeat(32),cfg={...config({}),adminToken:'test-admin'};
 const telegram=new TelegramService(cfg,async(url)=>{let result;if(url.endsWith('/getMe'))result={is_bot:true,username:'hunter_test_bot'};else if(url.endsWith('/getUpdates'))result=messages;else{sends++;result={message_id:10};}return new Response(JSON.stringify({ok:true,result}));});
 const alerts=new AlertService(db,telegram),scheduler={status:()=>({workers:[]}),resume:async()=>{}};
 server=createApp({db,cfg,scheduler,adapter:{stores:new Map(),session:{}},alerts}).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port;
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:'test-admin'})});
 const headers={'content-type':'application/json',cookie:login.headers.get('set-cookie').split(';')[0]};
 const post=(route,body={})=>fetch(base+route,{method:'POST',headers,body:JSON.stringify(body)});
 const connected=await post('/api/telegram/connect',{token});assert.equal(connected.status,200);const link=(await connected.json()).url;assert.ok(!link.includes(token));
 const stored=await db.one("SELECT value FROM settings WHERE key='telegram_pairing'");assert.ok(!stored.value.includes(token));const pending=JSON.parse(decryptCookie(stored.value,process.env.ENCRYPTION_KEY));
 messages=[{message:{chat:{id:111,type:'private'},text:'/start wrong'}},{message:{chat:{id:222,type:'group'},text:'/start '+pending.code}}];assert.equal((await post('/api/telegram/pair')).status,422);
 messages.push({message:{chat:{id:333,type:'private'},text:'/start '+pending.code}});assert.equal((await post('/api/telegram/pair')).status,200);assert.equal(cfg.chatId,'333');assert.equal(sends,0);
 assert.equal((await post('/api/telegram/test')).status,200);assert.equal(sends,1);
 assert.equal((await db.one("SELECT value FROM settings WHERE key='telegram_pairing'")),undefined);
 }finally{if(originalKey===undefined)delete process.env.ENCRYPTION_KEY;else process.env.ENCRYPTION_KEY=originalKey;if(server)await new Promise(r=>server.close(r));await client.close();}
});
