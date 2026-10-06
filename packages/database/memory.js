import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { readFile,mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Database } from './index.js';

// One application instance owns this working copy. PostgreSQL remains the
// durable source on startup; routine reads and scheduler writes stay in RAM.
const tables={
 products:['id'],users:['id'],settings:['key'],telegram_sessions:['chat_id'],
 telegram_subscribers:['bot_key','chat_id'],store_discovery:['id'],jobs:['id'],
 variations:['product_id','variation_key'],store_discovery_items:['discovery_id','product_id'],
 alerts:['id'],alert_deliveries:['alert_id','chat_id'],alert_watch:['product_id','variation_key'],
 price_history:['id'],scan_history:['id'],lazada_requests:['id'],lazada_metrics:['id']
};
const encode=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v);
const keyOf=(table,row)=>encode(tables[table].map(key=>String(row[key])));
const hash=row=>createHash('sha256').update(encode(row)).digest('hex');
const quote=name=>'"'+name.replaceAll('"','""')+'"';

export class MemoryDatabase extends Database {
 constructor(remote,intervalMs=900000){
  super(null);this.remote=remote;this.intervalMs=intervalMs;this.baseline=new Map();this.dirty=new Map();this.columns=new Map();this.version=0;this.tail=Promise.resolve();this.lastSavedAt=null;this.error=null;this.initialized=false;
 }
 track(sql){
  for(const match of sql.matchAll(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(\w+)/gi)){
   if(tables[match[1]])this.dirty.set(match[1],++this.version);
   // Cascading deletes can change dependent tables too.
   if(/^DELETE/i.test(match[0]))for(const table of Object.keys(tables))this.dirty.set(table,++this.version);
  }
 }
 facade(client,statements=null){
  return {
   query:async(sql,params=[])=>{const result=await client.query(sql,params.map(v=>v===undefined?null:v));if(statements)statements.push(sql);else this.track(sql);return result;},
   transaction:fn=>client.transaction(async tx=>{const changes=[];const result=await fn(this.facade(tx,changes));if(statements)statements.push(...changes);else for(const sql of changes)this.track(sql);return result;})
  };
 }
 async migrate(){
  if(this.initialized)return;
  await this.remote.migrate();
  // Keep Postgres's filesystem off the WASM heap. The working copy is still
  // local/ephemeral; Neon remains the durable source and checkpoint target.
  this.tempDirectory=await mkdtemp(path.join(tmpdir(),'price-hunter-'));
  this.memory=new PGlite({dataDir:this.tempDirectory,initialMemory:32*1024*1024});
  let bytes=0;
  try{
   await this.memory.waitReady;
   await this.memory.exec("SET work_mem='1MB'; SET maintenance_work_mem='8MB'; SET temp_buffers='1MB'; SET jit=off;");
   const schema=await readFile(new URL('./schema.sql',import.meta.url),'utf8');await this.memory.exec(schema);
   // A repeatable-read snapshot prevents half-loaded product/alert relationships.
   await this.remote.transaction(async remote=>{
    await remote.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    for(const table of Object.keys(tables)){
     const columns=(await remote.query('SELECT column_name FROM information_schema.columns WHERE table_schema=\'public\' AND table_name=$1 ORDER BY ordinal_position',[table])).rows.map(r=>r.column_name);
     this.columns.set(table,columns);
     let offset=0;
     for(;;){
      const rows=(await remote.query(`SELECT * FROM ${table} ORDER BY ${tables[table].map(quote).join(',')} LIMIT 500 OFFSET $1`,[offset])).rows;
      if(!rows.length)break;
      const json=encode(rows);bytes+=Buffer.byteLength(json);
      if(bytes>64*1024*1024)throw new Error('Runtime data exceeds the 64 MB memory copy limit');
      await this.memory.query(this.upsertSql(table),[json]);offset+=rows.length;
     }
    }
   });
   for(const table of Object.keys(tables)){
    if(this.columns.get(table).includes('id')&&tables[table][0]==='id'&&table!=='lazada_metrics')await this.resetSequence(this.memory,table);
    this.baseline.set(table,this.index((await this.memory.query(`SELECT * FROM ${table}`)).rows,table));
   }
   this.client=this.facade(this.memory);this.initialized=true;this.lastSavedAt=new Date().toISOString();
   this.timer=setInterval(()=>this.flush().catch(()=>{}),this.intervalMs);this.timer.unref();
  }catch(error){try{await this.memory.close();}finally{this.memory=null;await this.removeWorkingCopy();}throw error;}
 }
 upsertSql(table){
  const keys=tables[table],updates=this.columns.get(table).filter(c=>!keys.includes(c));
  return `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table},$1::jsonb) ON CONFLICT(${keys.map(quote).join(',')}) DO UPDATE SET ${updates.map(c=>`${quote(c)}=EXCLUDED.${quote(c)}`).join(',')}`;
 }
 index(rows,table){return new Map(rows.map(row=>[keyOf(table,row),hash(row)]));}
 async resetSequence(client,table){await client.query(`SELECT setval(pg_get_serial_sequence('${table}','id'),GREATEST(COALESCE((SELECT max(id) FROM ${table}),0),1),EXISTS(SELECT 1 FROM ${table}))`);}
 flush(){
  const task=this.tail.catch(()=>{}).then(()=>this.checkpoint());this.tail=task;return task;
 }
 async checkpoint(){
  if(!this.initialized||!this.dirty.size)return;
  const snapshot=await this.memory.transaction(async tx=>{
   const items=[];
   for(const [table,version] of this.dirty){const rows=(await tx.query(`SELECT * FROM ${table}`)).rows;items.push({table,version,rows,index:this.index(rows,table)});}
   return items;
  });
  const order=Object.keys(tables);
  const diffs=snapshot.sort((a,b)=>order.indexOf(a.table)-order.indexOf(b.table)).map(item=>{
   const old=this.baseline.get(item.table);
   const changed=item.rows.filter(row=>old.get(keyOf(item.table,row))!==item.index.get(keyOf(item.table,row)));
   // Retire old active jobs before inserting a newer job for the same product.
   changed.sort((a,b)=>Number(old.has(keyOf(item.table,b)))-Number(old.has(keyOf(item.table,a))));
   return {...item,changed,removed:[...old.keys()].filter(key=>!item.index.has(key)).map(key=>JSON.parse(key))};
  });
  try{
   if(diffs.some(d=>d.changed.length||d.removed.length))await this.remote.transaction(async tx=>{
    // Delete children before parents, then insert/update parents before children.
    for(const d of [...diffs].reverse())for(const key of d.removed)await tx.query(`DELETE FROM ${d.table} WHERE ${tables[d.table].map((c,i)=>`${quote(c)}=$${i+1}`).join(' AND ')}`,key);
    for(const d of diffs)for(let i=0;i<d.changed.length;i+=100)await tx.query(this.upsertSql(d.table),[encode(d.changed.slice(i,i+100))]);
    for(const d of diffs)if(d.changed.length&&tables[d.table][0]==='id'&&d.table!=='lazada_metrics')await this.resetSequence(tx,d.table);
   });
   for(const d of diffs){this.baseline.set(d.table,d.index);if(this.dirty.get(d.table)===d.version)this.dirty.delete(d.table);}
   this.lastSavedAt=new Date().toISOString();this.error=null;
  }catch(error){this.error='Chưa lưu được dữ liệu. Bot giữ thay đổi trong bộ nhớ và sẽ thử lại.';throw error;}
 }
 status(){return {mode:'MEMORY',workingStorage:'LOCAL_TEMP',checkpointSeconds:this.intervalMs/1000,lastSavedAt:this.lastSavedAt,pendingTables:this.dirty.size,error:this.error};}
 async removeWorkingCopy(){
  if(!this.tempDirectory)return;
  const directory=path.resolve(this.tempDirectory),parent=path.resolve(tmpdir());
  if(path.dirname(directory)!==parent||!path.basename(directory).startsWith('price-hunter-'))throw new Error('Unsafe working-copy cleanup path');
  await rm(directory,{recursive:true,force:true});this.tempDirectory=null;
 }
 async close(){clearInterval(this.timer);await this.flush();await this.memory?.close();await this.removeWorkingCopy();await this.remote.close();}
}
