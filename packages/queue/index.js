import { randomUUID } from 'node:crypto';
import { AppError } from '../shared/index.js';
import { scanWindow } from '../shared/scan-window.js';
export class DurableQueue {
 constructor(db) { this.db=db; }
 async enqueue(kind,id,priority=3) {
  await this.db.query(`INSERT INTO jobs(kind,ref_id,priority) VALUES($1,$2,$3) ON CONFLICT(kind,ref_id) WHERE status IN ('PENDING','RUNNING') DO UPDATE SET priority=LEAST(jobs.priority,EXCLUDED.priority)`,[kind,id,priority]);
  if(kind==='SCAN')await this.db.query('UPDATE products SET priority=$2 WHERE id=$1',[id,priority]);
 }
 async recover() {
  await this.db.query("UPDATE jobs SET status='PENDING',lease_until=NULL,lease_token=NULL WHERE status='RUNNING' AND lease_until<now()");
  await this.db.query("UPDATE alerts SET status='PENDING',lease_until=NULL,lease_token=NULL WHERE status='RUNNING' AND lease_until<now()");
 }
 async applyScanWindow(window=scanWindow()){
  await this.db.transaction(async tx=>{
   const previous=await tx.one("SELECT value FROM settings WHERE key='night_scan_active'");
   if(window.active){
    await tx.query("UPDATE jobs SET available_at=GREATEST(available_at,to_timestamp($1::double precision/1000.0)) WHERE status='PENDING'",[window.endAt]);
    await tx.query("UPDATE products SET next_scan_at=GREATEST(next_scan_at,to_timestamp($1::double precision/1000.0)) WHERE status='ACTIVE'",[window.endAt]);
   }else if(previous?.value==='true'){
    await tx.query("UPDATE jobs j SET available_at=now() FROM products p WHERE j.kind='SCAN' AND j.ref_id=p.id AND j.status='PENDING' AND p.status='ACTIVE' AND p.error_code IS NULL");
    await tx.query("UPDATE products SET next_scan_at=now() WHERE status='ACTIVE' AND NOT telegram_draft AND error_code IS NULL");
   }
   await tx.query("INSERT INTO settings(key,value) VALUES('night_scan_active',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[String(window.active)]);
  });
 }
 async schedule() {
  await this.db.query(`INSERT INTO jobs(kind,ref_id,priority) SELECT 'SCAN',id,CASE WHEN lowest_price IS NOT NULL AND (min_price IS NOT NULL OR max_price IS NOT NULL) AND (min_price IS NULL OR lowest_price>=min_price) AND (max_price IS NULL OR lowest_price<=max_price) THEN 2 WHEN next_scan_at<=now()-(scan_interval*interval '1 second') THEN 3 ELSE 4 END FROM products WHERE status='ACTIVE' AND NOT telegram_draft AND next_scan_at<=now() ORDER BY next_scan_at LIMIT 50 ON CONFLICT(kind,ref_id) WHERE status IN ('PENDING','RUNNING') DO UPDATE SET priority=LEAST(jobs.priority,EXCLUDED.priority)`);
  await this.db.query("UPDATE products p SET priority=j.priority FROM jobs j WHERE j.kind='SCAN' AND j.ref_id=p.id AND j.status IN ('PENDING','RUNNING') AND p.priority<>j.priority");
  await this.db.query(`INSERT INTO jobs(kind,ref_id,priority) SELECT 'DISCOVERY',id,5 FROM store_discovery WHERE status IN ('PENDING','RUNNING') ORDER BY created_at LIMIT 20 ON CONFLICT(kind,ref_id) WHERE status IN ('PENDING','RUNNING') DO NOTHING`);
 }
 async metrics(){return this.db.one(`SELECT count(*) FILTER (WHERE status='PENDING')::int AS pending,count(*) FILTER (WHERE status='RUNNING')::int AS running,COALESCE(EXTRACT(EPOCH FROM now()-min(created_at) FILTER (WHERE status='PENDING')),0)::double precision AS oldest_age_seconds,COALESCE(EXTRACT(EPOCH FROM now()-min(created_at) FILTER (WHERE status='PENDING' AND kind='SCAN')),0)::double precision AS oldest_scan_age_seconds FROM jobs WHERE status IN ('PENDING','RUNNING')`);}
 async claim(discoveryAllowed=true) {
  if(scanWindow().active)return null;
  return this.db.one(`WITH candidate AS (SELECT id FROM jobs WHERE status='PENDING' AND available_at<=now() AND ($1::boolean OR kind<>'DISCOVERY') ORDER BY priority,available_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
   UPDATE jobs j SET status='RUNNING',lease_token=$2,lease_until=now()+interval '60 seconds',attempts=attempts+1 FROM candidate c WHERE j.id=c.id RETURNING j.*`,[discoveryAllowed,randomUUID()]);
 }
 async withLease(job,fn) {
  return this.db.transaction(async tx=>{
   const owned=await tx.one("SELECT id FROM jobs WHERE id=$1 AND lease_token=$2 AND status='RUNNING' AND lease_until>now() FOR UPDATE",[job.id,job.lease_token]);
   if(!owned)throw new AppError('LEASE_LOST','Lượt quét đã được chuyển cho worker khác.',409);
   return fn(tx);
  });
 }
 async heartbeat(job) { const r=await this.db.query("UPDATE jobs SET lease_until=now()+interval '60 seconds' WHERE id=$1 AND lease_token=$2 AND status='RUNNING' AND lease_until>now()",[job.id,job.lease_token]); if(!r.rowCount) throw new AppError('LEASE_LOST','Lượt quét đã hết quyền xử lý.',409); }
 async finish(job,more=false) { const r=await this.db.query("UPDATE jobs SET status=$3,lease_token=NULL,lease_until=NULL,available_at=now() WHERE id=$1 AND lease_token=$2 AND status='RUNNING' AND lease_until>now()",[job.id,job.lease_token,more?'PENDING':'DONE']);if(!r.rowCount)throw new AppError('LEASE_LOST','Không thể hoàn tất lượt quét đã hết quyền xử lý.',409); }
 async retry(job,delay=5000) { const r=await this.db.query("UPDATE jobs SET status='PENDING',available_at=now()+($3::int*interval '1 millisecond'),lease_until=NULL,lease_token=NULL WHERE id=$1 AND lease_token=$2 AND status='RUNNING' AND lease_until>now()",[job.id,job.lease_token,delay]);if(!r.rowCount)throw new AppError('LEASE_LOST','Không thể thay đổi lượt quét đã hết quyền xử lý.',409); }
}
