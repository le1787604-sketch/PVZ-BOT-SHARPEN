import { createHash } from 'node:crypto';
import { HttpSession, encryptCookie, decryptCookie } from './index.js';
import { AppError } from '../shared/index.js';

// Each session keeps its own cookies. All sessions share the same request gate,
// including its budget and cooldown. A challenge disables only its own session;
// the request gate stops globally when no enabled session remains usable.
export class CookiePool {
 constructor(db,parent,key){this.db=db;this.parent=parent;this.key=key;this.entries=[];this.cursor=0;}
 async load(){
  this.entries=[];this.cursor=0;
  const rows=(await this.db.query('SELECT * FROM lazada_cookies ORDER BY id')).rows;
  for(const row of rows)this.attach(row);
  if(!rows.length&&this.parent.cookie&&this.key){await this.add('Phiên chính',this.parent.cookie);if(this.parent.traffic.blocked)await this.record(this.entries[0],new AppError(this.parent.traffic.blocked,'Phiên đang cần xác minh.'));}
  if(this.entries.length===1&&this.entries[0].state==='READY'&&this.parent.traffic.blocked)await this.record(this.entries[0],new AppError(this.parent.traffic.blocked,'Phiên đang cần xác minh.'));
 }
 attach(row){
  const session=new HttpSession(this.parent.cfg,decryptCookie(row.encrypted_cookie,this.key),this.parent.fetcher);
  session.agent.close().catch(()=>{});session.agent=this.parent.agent;session.traffic=this.parent.traffic;
  const entry={...row,session,scans:0,lastWrite:0};
  session.sessionPolicy={
   assertReady:()=>{if(!entry.enabled||!['READY','OK'].includes(entry.state))throw new AppError('SESSION_UNAVAILABLE','Phiên này đang tạm dừng. Lượt sau sẽ dùng phiên còn hợp lệ.');},
   onChallenge:async error=>{await this.record(entry,error);return this.readyEntries().length>0;}
  };
  this.entries.push(entry);
 }
 publicList(){return this.entries.map(e=>({id:e.id,label:e.label,enabled:e.enabled,state:e.state,verification_confirmed:e.verification_confirmed,last_success_at:e.last_success_at,scans:e.scans}));}
 async add(label,cookie){
  if(this.entries.length>=5)throw new AppError('COOKIE_LIMIT','Tối đa 5 cookie.');
  const fingerprint=createHash('sha256').update(cookie).digest('hex');
  if(this.entries.some(e=>e.fingerprint===fingerprint))throw new AppError('DUPLICATE_COOKIE','Cookie này đã có trong danh sách.');
  const row=await this.db.one('INSERT INTO lazada_cookies(label,encrypted_cookie,fingerprint) VALUES($1,$2,$3) RETURNING *',[label,encryptCookie(cookie,this.key),fingerprint]);
  this.attach(row);return this.publicList();
 }
 async replacePrimary(cookie){
  if(!this.entries.length)return this.add('Phiên chính',cookie);
  return this.replace(this.entries[0].id,cookie);
 }
 async replace(id,cookie){
  const e=this.entries.find(x=>String(x.id)===String(id));if(!e)throw new AppError('NOT_FOUND','Không tìm thấy cookie.',404);
  const fingerprint=createHash('sha256').update(cookie).digest('hex');
  if(this.entries.some(x=>x!==e&&x.fingerprint===fingerprint))throw new AppError('DUPLICATE_COOKIE','Cookie này đã có ở một phiên khác.');
  await this.db.query("UPDATE lazada_cookies SET encrypted_cookie=$1,fingerprint=$2,state='READY',verification_confirmed=false,enabled=true,last_success_at=NULL WHERE id=$3",[encryptCookie(cookie,this.key),fingerprint,e.id]);
  Object.assign(e,{fingerprint,state:'READY',verification_confirmed:false,enabled:true,last_success_at:null});e.session.cookie=cookie;
 }
 async setEnabled(id,enabled){
  const e=this.entries.find(x=>String(x.id)===String(id));if(!e)throw new AppError('NOT_FOUND','Không tìm thấy cookie.',404);
  await this.db.query('UPDATE lazada_cookies SET enabled=$1 WHERE id=$2',[enabled,e.id]);e.enabled=enabled;
 }
 readyEntries(){return this.entries.filter(e=>e.enabled&&['READY','OK'].includes(e.state));}
 choose(){
  if(!this.entries.length)return {session:this.parent};
  const ready=this.readyEntries();
  if(!ready.length){const verifying=this.entries.some(e=>e.enabled&&e.state==='VERIFY_REQUIRED');throw new AppError(verifying?'BLOCKED':'AUTH_ERROR',verifying?'Phiên đang tạm dừng vì Lazada yêu cầu xác minh. Cập nhật cookie sau xác minh.':'Không có cookie sẵn sàng. Cập nhật phiên đã xác minh hoặc bật một phiên hợp lệ.');}
  return ready[this.cursor++%ready.length];
 }
 async record(entry,error){
  if(!entry.id)return;
  if(error){
   if(!error.upstreamResponse||!['BLOCKED','AUTH_ERROR'].includes(error.code))return;
   const state=error.code==='BLOCKED'?'VERIFY_REQUIRED':'EXPIRED';
   if(entry.state===state&&entry.verification_confirmed)return;
   entry.state=state;
   entry.verification_confirmed=true;await this.db.query('UPDATE lazada_cookies SET state=$1,verification_confirmed=true WHERE id=$2',[entry.state,entry.id]);return;
  }
  entry.scans++;entry.last_success_at=new Date().toISOString();
  const changed=entry.state!=='OK';entry.state='OK';entry.verification_confirmed=false;
  if(changed||Date.now()-entry.lastWrite>60000){entry.lastWrite=Date.now();await this.db.query("UPDATE lazada_cookies SET state='OK',verification_confirmed=false,last_success_at=$1 WHERE id=$2",[entry.last_success_at,entry.id]);}
 }
}
