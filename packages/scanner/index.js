import { monitorEventLoopDelay } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { keepTop3,priceMatches,sleep,AppError } from '../shared/index.js';
import { DurableQueue } from '../queue/index.js';
import { productFields } from '../lazada/index.js';
import { scanWindow,nextScanAt } from '../shared/scan-window.js';
export class ResourceGuard {
 constructor(cfg){this.cfg=cfg;this.limit=cfg.maxWorkers;this.healthy=0;this.pressure=false;this.lag=monitorEventLoopDelay({resolution:40});this.lag.enable();}
 sample(rss=process.memoryUsage().rss,lag=this.lag.mean/1e6){
  this.rss=rss;this.lagMs=Number.isFinite(lag)?lag:0;this.lag.reset();
  if(!this.cfg.adaptive)return this.limit;
  const fraction=rss/(this.cfg.memoryMb*1024*1024);
  // Network timeouts and queued work are handled by the shared traffic governor.
  // They do not indicate that the local process lacks RAM or CPU capacity.
  this.load=fraction>.9||this.lagMs>this.cfg.lagMs*2?'CRITICAL':fraction>.8||this.lagMs>this.cfg.lagMs?'HIGH_LOAD':'NORMAL';
  if(this.load!=='NORMAL'){this.limit=1;this.pressure=true;this.healthy=0;}
  else if(fraction<.75&&this.lagMs<this.cfg.lagMs*.8){if(++this.healthy>=5){this.limit=this.cfg.maxWorkers;this.pressure=false;}}
  else this.healthy=0;
  return this.limit;
 }
 close(){this.lag.disable();}
}
export class ScanWorker {
 constructor(db,adapter,alerts,cfg){Object.assign(this,{db,adapter,alerts,cfg});}
 async scan(id,lease){
  const write=fn=>lease?lease.run(fn):this.db.transaction?this.db.transaction(fn):fn(this.db);
  const p=await this.db.product(id);if(!p||p.status!=='ACTIVE')return;
  const start=Date.now(),top=[],freshVariations=[],observations=[],scanToken=randomUUID();let count=0,available=0,soldOut=0,cached=false,observedAt=null;
  for await(const v of this.adapter.scan({...p,deadlineAt:start+p.scan_interval*1000})) {
   count++;cached=v.cached===true;observedAt=v.observedAt??null;if(!cached)observations.push(v); if(v.productName)p.name=v.productName;if(v.imageUrl)p.image_url=v.imageUrl;
   if(v.available!==true||v.stockStatus!=='IN_STOCK'){if(v.stockStatus==='OUT_OF_STOCK')soldOut++;continue;}available++;keepTop3(top,v);
   if(!cached)freshVariations.push(v);
   // Let other work run while processing products with many variations.
   if(count%25===0) await sleep(0);
  }
  if(count===0)throw new AppError('INCOMPLETE_VARIATIONS','Sản phẩm không có phân loại hợp lệ.');
  const resultStatus=cached?'CACHED':available?'SUCCESS':soldOut===count?'OUT_OF_STOCK':'STOCK_UNCONFIRMED';
  let duration=Date.now()-start;
  await write(async tx=>{
  const current=await tx.one?.("SELECT status,scan_interval,min_price,max_price,affiliate_url,telegram_draft FROM products WHERE id=$1 FOR UPDATE",[p.id]);
  if(tx.one&&current?.status!=='ACTIVE')return;
  if(current)Object.assign(p,current);
  if(!p.telegram_draft)for(const v of freshVariations){
   if(priceMatches(v.price,p.min_price,p.max_price))await this.alerts.reserve(p,v,top,duration,tx,scanToken);
  }
  duration=Date.now()-start;
  await tx.query('UPDATE products SET last_attempt_at=now(),last_attempt_duration=$2 WHERE id=$1',[p.id,duration]);
  await tx.query(`UPDATE products SET name=$2,lowest_price=$3,lowest_variation=$4,top3=$5::jsonb,last_scan_at=to_timestamp($7::double precision/1000.0),last_scan_duration=$6,error_code=NULL,error_message=NULL,consecutive_errors=0,last_status=$8,priority=4,updated_at=now(),image_url=COALESCE($9,image_url),last_scan_token=CASE WHEN $10 THEN last_scan_token ELSE $11 END,status=CASE WHEN telegram_draft THEN 'PAUSED' ELSE status END WHERE id=$1`,[p.id,p.name,top[0]?.price??null,top[0]?.name??null,JSON.stringify(top),duration,observedAt??Date.now(),resultStatus,p.image_url||null,cached,scanToken]);
  if(!cached){
  // End a sale episode only on fresh, conclusive price or availability data.
  const ended=observations.filter(v=>['OUT_OF_STOCK','UNAVAILABLE'].includes(v.stockStatus)||(v.stockStatus==='IN_STOCK'&&!priceMatches(v.price,p.min_price,p.max_price))).map(v=>String(v.id));
  await tx.query('DELETE FROM alert_watch WHERE product_id=$1 AND variation_key=ANY($2::text[]) AND scan_token IS DISTINCT FROM $3',[p.id,ended,scanToken]);}
  // Compact current snapshots: top three only. All variations were evaluated above.
  await tx.query('DELETE FROM variations WHERE product_id=$1 AND NOT (variation_key=ANY($2::text[]))',[p.id,top.map(v=>String(v.id))]);
  if(top.length)await tx.query(`INSERT INTO variations(product_id,variation_key,name,price,url)
   SELECT $1,v.id,v.name,v.price,v.url FROM jsonb_to_recordset($2::jsonb) AS v(id text,name text,price bigint,url text) WHERE true
   ON CONFLICT(product_id,variation_key) DO UPDATE SET name=EXCLUDED.name,price=EXCLUDED.price,url=EXCLUDED.url,updated_at=now()
   WHERE (variations.name,variations.price,variations.url) IS DISTINCT FROM (EXCLUDED.name,EXCLUDED.price,EXCLUDED.url)`,[p.id,JSON.stringify(top.map(v=>({id:String(v.id),name:v.name,price:v.price,url:v.url})))]);
  if(!cached&&this.cfg.history&&available)await tx.query('INSERT INTO price_history(product_id,price) VALUES($1,$2)',[p.id,top[0].price]);
  await tx.query('INSERT INTO scan_history(product_id,duration_ms,variation_count,status) VALUES($1,$2,$3,$4)',[p.id,duration,count,resultStatus]);
  // The cycle includes scanning and persistence; skip missed slots rather than catch up.
  const nextStart=nextScanAt(start,current?.scan_interval??p.scan_interval);
  await tx.query('UPDATE products SET next_scan_at=to_timestamp($2::double precision/1000.0) WHERE id=$1',[p.id,nextStart]);
  });
 }
}
export class StoreDiscoveryService {
 constructor(db,queue,adapter){Object.assign(this,{db,queue,adapter});}
 async page(id,lease){
  const write=fn=>lease?lease.run(fn):this.db.transaction(fn);
  const s=await this.db.one('SELECT id,store_url,store_id,store_name,keyword,min_price,max_price,scan_interval,page,status,page_size,pagination_total FROM store_discovery WHERE id=$1',[id]);
  if(!s||['COMPLETED','FAILED'].includes(s.status))return false;
  await write(tx=>tx.query("UPDATE store_discovery SET status='RUNNING',started_at=COALESCE(started_at,now()) WHERE id=$1",[id]));
  const result=await this.adapter.discoveryPage(s,s.page);
  await write(async tx=>{
   const current=await tx.one('SELECT page FROM store_discovery WHERE id=$1 FOR UPDATE',[id]);
   if(!current||current.page!==s.page)throw new AppError('LEASE_LOST','Trang cửa hàng đã được xử lý ở lượt khác.',409);
   if((s.page_size!=null&&s.page_size!==result.pageSize)||(s.pagination_total!=null&&Number(s.pagination_total)!==result.total))throw new AppError('INCOMPLETE_DISCOVERY','Phân trang cửa hàng đã thay đổi trong khi tìm sản phẩm.');
   if(result.pageSize!=null)await tx.query('UPDATE store_discovery SET page_size=$2,pagination_total=$3 WHERE id=$1',[id,result.pageSize,result.total]);
   let added=0,duplicates=0;
   for(const item of result.products){
    const p=await tx.upsertProduct({...item,min_price:s.min_price,max_price:s.max_price,scan_interval:s.scan_interval,source:'STORE_DISCOVERY',source_store_name:s.store_name});
    const recorded=await tx.one('INSERT INTO store_discovery_items(discovery_id,product_id,was_added) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING product_id',[id,p.id,p.added]);
    if(recorded){p.added?added++:duplicates++;}
   await tx.query(`INSERT INTO jobs(kind,ref_id,priority) VALUES('SCAN',$1,4) ON CONFLICT(kind,ref_id) WHERE status IN ('PENDING','RUNNING') DO NOTHING`,[p.id]);
   }
   await tx.query("UPDATE store_discovery SET page=page+1,found_count=found_count+$2,added_count=added_count+$3,duplicate_count=duplicate_count+$4 WHERE id=$1",[id,added+duplicates,added,duplicates]);
   if(!result.hasMore){await tx.query("UPDATE store_discovery SET status='COMPLETED',completed_at=now(),store_url=NULL,store_id=NULL,min_price=NULL,max_price=NULL,page=NULL,page_size=NULL,pagination_total=NULL WHERE id=$1",[id]);await tx.query('DELETE FROM store_discovery_items WHERE discovery_id=$1',[id]);}
  });
  return result.hasMore;
 }
}
export class ScanScheduler {
 constructor(db,queue,worker,discovery,cfg,guard=new ResourceGuard(cfg)){
  Object.assign(this,{db,queue,worker,discovery,cfg,guard});this.slots=Array.from({length:cfg.maxWorkers},(_,i)=>({id:i+1,state:'IDLE',job:null}));this.tasks=new Set();this.running=false;this.blocked=null;this.error=null;this.tickCount=0;this.policyTail=Promise.resolve();
 }
 async execute(slot,job){
  slot.state='SCANNING';slot.job={kind:job.kind,id:job.ref_id};
  let lost=false;
  const lease={run:fn=>{if(lost)throw new AppError('LEASE_LOST','Lượt quét đã hết quyền xử lý.',409);return this.queue.withLease(job,fn);}};
  const heartbeat=setInterval(()=>this.queue.heartbeat(job).catch(()=>{lost=true;}),15000);heartbeat.unref();
  try{if(job.kind==='SCAN')await lease.run(tx=>tx.query("UPDATE products SET last_scan_started_at=now() WHERE id=$1 AND status='ACTIVE'",[job.ref_id]));const more=job.kind==='SCAN'?(await this.worker.scan(job.ref_id,lease),false):await this.discovery.page(job.ref_id,lease);await this.queue.finish(job,more);}
  catch(e){
   if(e.code==='LEASE_LOST'||lost)return;
   if(e.code==='NIGHT_PAUSED'){await this.queue.withLease(job,async tx=>{const end=scanWindow().endAt||Date.now()+1000;await new DurableQueue(tx).retry(job,Math.max(1000,end-Date.now()));if(job.kind==='SCAN')await tx.query('UPDATE products SET next_scan_at=GREATEST(next_scan_at,to_timestamp($2::double precision/1000.0)) WHERE id=$1',[job.ref_id,end]);});return;}
   const code=e.code||'SCAN_ERROR';const sessionOnly=e.sessionLimited===true||code==='SESSION_UNAVAILABLE';const blocked=!sessionOnly&&['AUTH_ERROR','BLOCKED'].includes(code);
   const localFailure=!blocked&&!sessionOnly&&code!=='TRANSIENT';
   await this.queue.withLease(job,async tx=>{
   if(blocked){this.blocked=code;await tx.query("INSERT INTO settings(key,value) VALUES('lazada_blocked',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[code]);}
   if(job.kind==='SCAN'){
    await tx.query('UPDATE products SET last_attempt_at=now(),last_attempt_duration=GREATEST(0,EXTRACT(EPOCH FROM now()-last_scan_started_at)*1000)::integer WHERE id=$1',[job.ref_id]);
    const cycle=localFailure?await tx.one('SELECT scan_interval,last_scan_started_at FROM products WHERE id=$1',[job.ref_id]):null;
    const delay=cycle?Math.max(1,Math.ceil((nextScanAt(new Date(cycle.last_scan_started_at||Date.now()).getTime(),cycle.scan_interval)-Date.now())/1000)):sessionOnly?30:300;
    const updated=await tx.query("UPDATE products SET error_code=$2,last_status=$2,consecutive_errors=consecutive_errors+1,error_message=$3,status=CASE WHEN status='PAUSED' THEN 'PAUSED' ELSE $4 END,next_scan_at=now()+($5::int*interval '1 second') WHERE id=$1",[job.ref_id,code,String(e.message).slice(0,250),blocked?'BLOCKED':'ACTIVE',delay]);
    if(updated.rowCount)await tx.query("INSERT INTO scan_history(product_id,status) VALUES($1,$2)",[job.ref_id,code]);
   }else if(!blocked&&!sessionOnly&&code!=='TRANSIENT'){
    await tx.query("UPDATE store_discovery SET status='FAILED',error_message=$2,completed_at=now(),store_url=NULL,store_id=NULL,min_price=NULL,max_price=NULL,page=NULL,page_size=NULL,pagination_total=NULL WHERE id=$1",[job.ref_id,String(e.message).slice(0,250)]);
    await tx.query('DELETE FROM store_discovery_items WHERE discovery_id=$1',[job.ref_id]);
   }
   const q=new DurableQueue(tx);
   if(sessionOnly)await q.retry(job,30000);
   else if(blocked)await q.retry(job,60000);
   else if((code==='TRANSIENT'||!e.code)&&job.attempts<(this.cfg.retries??2)+1)await q.retry(job,Math.min(300000,5000*2**Math.min(job.attempts,5)));
   else await q.finish(job);
   });
  }finally{clearInterval(heartbeat);slot.state='IDLE';slot.job=null;}
 }
 withPolicy(fn){const task=this.policyTail.catch(()=>{}).then(fn);this.policyTail=task;return task;}
 async tick(){return this.withPolicy(()=>this.tickState());}
 async tickState(){
  const window=scanWindow();if(this.nightMode!==window.active){await this.queue.applyScanWindow(window);this.nightMode=window.active;}
  if(window.active)return;
  await this.queue.recover();this.queueMetrics=await this.queue.metrics();
  const traffic=this.worker.adapter.session?.traffic;
  this.guard.sample();
  if(++this.tickCount%3600===0)await this.db.cleanup(this.cfg);
  this.blocked=(await this.db.one("SELECT value FROM settings WHERE key='lazada_blocked'"))?.value||null;
  if(traffic?.blocked&&!this.blocked){await traffic.persist();this.blocked=traffic.blocked;}
  if(this.blocked&&traffic&&!traffic.blocked)await traffic.block(this.blocked);
  if(this.blocked){
   if(!this.tasks.size&&traffic?.canProbe()&&!this.worker.adapter.cookiePool?.entries.some(e=>['VERIFY_REQUIRED','EXPIRED'].includes(e.state))){
    const product=await this.db.one("SELECT COALESCE(fetch_url,normalized_url) AS url FROM products WHERE status='BLOCKED' OR status='ACTIVE' ORDER BY next_scan_at LIMIT 1");
    if(product&&await traffic.beginProbe()){
     try{productFields(await this.worker.adapter.session.fetchPage(product.url,true));await traffic.finishProbe(true);await this.resumeState(false);}
     catch{await traffic.finishProbe(false);}
    }
   }
   return;
  }
  await this.queue.schedule();
  const effectiveLimit=Math.min(this.guard.limit,this.worker.adapter.workerLimit?.(this.cfg.maxWorkers)??this.cfg.maxWorkers);
  for(const slot of this.slots.slice(0,effectiveLimit)){
   if(slot.state!=='IDLE')continue; if(this.tasks.size>=effectiveLimit)break;
   const job=await this.queue.claim(!this.guard.pressure&&!window.active&&this.worker.adapter.engine!=='browser-script');if(!job)break;
   const task=this.execute(slot,job).catch(()=>{this.error='Lỗi lưu kết quả. Công việc sẽ được khôi phục từ cơ sở dữ liệu.';}).finally(()=>this.tasks.delete(task));this.tasks.add(task);
  }
 }
 async run(){this.running=true;while(this.running){try{await this.tick();this.error=null;}catch(e){this.error='Mất kết nối cơ sở dữ liệu. Đang thử lại.';}await sleep(1000);}}
 async resume(resetTraffic=true){return this.withPolicy(()=>this.resumeState(resetTraffic));}
 async resumeState(resetTraffic=true){
  // A scheduler read of the old blocked setting must finish before a reset.
  // Also drain old worker results so they cannot restore that setting later.
  await Promise.allSettled([...this.tasks]);
  if(resetTraffic)await this.worker.adapter.session?.traffic?.resume();
  await this.db.transaction(async tx=>{await tx.query("UPDATE products SET status='ACTIVE',next_scan_at=now(),error_code=NULL,error_message=NULL WHERE status='BLOCKED'");await tx.query("UPDATE products SET last_scan_token=NULL WHERE status='ACTIVE'");await tx.query("DELETE FROM settings WHERE key='lazada_blocked'");await tx.query("UPDATE jobs SET available_at=now(),attempts=0 WHERE status='PENDING'");});this.blocked=null;
 }
 async stop(){this.running=false;await Promise.allSettled([...this.tasks]);this.guard.close();}
 status(){return {workers:this.slots,concurrency:Math.min(this.guard.limit,this.worker.adapter.workerLimit?.(this.cfg.maxWorkers)??this.cfg.maxWorkers),memoryMb:Math.round((this.guard.rss||process.memoryUsage().rss)/1048576),lagMs:Math.round(this.guard.lagMs||0),pressure:this.guard.pressure,resourceState:this.guard.load||'NORMAL',queueMetrics:this.queueMetrics,scanWindow:scanWindow(),blocked:this.blocked,error:this.error};}
}
