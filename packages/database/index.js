import pg from 'pg';
import { readFile } from 'node:fs/promises';
export class Database {
 constructor(client) { this.client = client; }
 static open(cfg) {
  let connectionString=cfg.databaseUrl;
  if(connectionString){const url=new URL(connectionString);if(['prefer','require','verify-ca'].includes(url.searchParams.get('sslmode'))&&url.searchParams.get('uselibpqcompat')!=='true'){url.searchParams.set('sslmode','verify-full');connectionString=url.href;}}
  return new Database(new pg.Pool({connectionString,max:2,idleTimeoutMillis:30000,connectionTimeoutMillis:5000,ssl:cfg.dbSsl?{rejectUnauthorized:true}:false}));
 }
 async query(sql,params=[]) { const result=await this.client.query(sql,params);return {...result,rowCount:result.rowCount??result.affectedRows}; }
 async transaction(fn) {
  if(this.client.transaction) return this.client.transaction(tx=>fn(new Database(tx)));
  const client=await this.client.connect();try{await client.query('BEGIN');const result=await fn(new Database(client));await client.query('COMMIT');return result;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 }
 async migrate() { const sql=await readFile(new URL('./schema.sql',import.meta.url),'utf8'); if(this.client.exec)await this.client.exec(sql);else await this.query(sql); }
 async one(sql,params=[]) { return (await this.query(sql,params)).rows[0]; }
 async product(id) { return this.one('SELECT id,lazada_product_id,normalized_url,fetch_url,affiliate_url,name,min_price,max_price,scan_interval,status,source_store_name,telegram_draft,lowest_price,lowest_variation,top3,last_status FROM products WHERE id=$1',[id]); }
 async upsertProduct(p) {
   const inserted=await this.one(`INSERT INTO products(lazada_product_id,normalized_url,name,min_price,max_price,scan_interval,source,source_store_name,fetch_url,affiliate_url)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id`,[p.lazada_product_id,p.normalized_url,p.name||'Đang lấy tên…',p.min_price??null,p.max_price??null,p.scan_interval||30,p.source||'MANUAL',p.source_store_name??null,p.fetch_url??p.normalized_url,p.affiliate_url??null]);
   if (inserted) return {...inserted,added:true};
   const matches=(await this.query('SELECT id FROM products WHERE lazada_product_id=$1 OR normalized_url=$2 ORDER BY id',[p.lazada_product_id,p.normalized_url])).rows;
   if(matches.length!==1)throw new Error('Conflicting product identity; existing records were preserved');
   const existing=matches[0];
   // Discovery never overwrites a user’s existing targets or source.
   if(p.name) await this.query('UPDATE products SET name=$2,updated_at=now() WHERE id=$1 AND name=\'Đang lấy tên…\'',[existing.id,p.name]);
   if(p.affiliate_url&&p.source!=='STORE_DISCOVERY')await this.query('UPDATE products SET affiliate_url=$2,updated_at=now() WHERE id=$1',[existing.id,p.affiliate_url]);
   return {...existing,added:false};
 }
 async dashboard() {
  const counts=await this.one(`SELECT (SELECT count(*) FROM products WHERE NOT telegram_draft) AS products,(SELECT count(*) FROM jobs WHERE status='PENDING') AS queue,(SELECT count(*) FROM alerts WHERE status='SENT') AS alerts,(SELECT count(*) FROM alerts WHERE status='PENDING') AS pending_alerts`);
  return counts;
 }
 async cleanup(cfg) {
  await this.query("DELETE FROM price_history WHERE created_at < now()-($1::int*interval '1 day')",[cfg.priceRetention]);
  await this.query("DELETE FROM scan_history WHERE created_at < now()-($1::int*interval '1 day')",[cfg.scanRetention]);
  await this.query("DELETE FROM lazada_requests WHERE created_at < now()-interval '7 days'");
  // Keep alert fingerprints while tracking a product; deleting them would resend identical prices.
  await this.query("UPDATE alerts SET payload='{}'::jsonb WHERE status='SENT' AND sent_at < now()-($1::int*interval '1 day') AND payload <> '{}'::jsonb",[cfg.scanRetention]);
  await this.query("DELETE FROM jobs WHERE status='DONE'");
  await this.query("DELETE FROM store_discovery WHERE completed_at < now()-interval '7 days'");
 }
 async close() { await this.client.end?.(); }
}
