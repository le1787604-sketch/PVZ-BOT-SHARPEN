import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { Database } from '../packages/database/index.js';
import { DurableQueue } from '../packages/queue/index.js';
test('PostgreSQL two independent connections skip locked jobs and recover crashed leases',{skip:!process.env.DATABASE_TEST_URL},async()=>{
 const schema='price_hunter_test_'+randomBytes(8).toString('hex');
 const pool=new pg.Pool({connectionString:process.env.DATABASE_TEST_URL,max:3});
 let a,b;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);
  a=await pool.connect();b=await pool.connect();
  for(const c of [a,b])await c.query(`SET search_path TO ${schema}`);
  const da=new Database(a),db=new Database(b),qa=new DurableQueue(da),qb=new DurableQueue(db);
  await da.migrate();await qa.enqueue('SCAN',1,1);await qa.enqueue('SCAN',2,2);
  await a.query('BEGIN');const first=await qa.claim();
  const second=await qb.claim();assert.notEqual(first.id,second.id);assert.equal(first.priority,1);assert.equal(second.priority,2);
  // Abandoned transaction rolls back: another worker can take the first job again.
  await a.query('ROLLBACK');assert.equal((await qb.claim()).id,first.id);
  await b.query("UPDATE jobs SET lease_until=now()-interval '1 minute' WHERE id=$1",[second.id]);await qb.recover();assert.equal((await qb.claim()).id,second.id);
 } finally {
  if(a){await a.query('ROLLBACK').catch(()=>{});a.release();}b?.release();
  // Generated schema only; existing user schemas are never selected or deleted.
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await pool.end();
 }
});
