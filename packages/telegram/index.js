import { randomUUID,createHash } from 'node:crypto';
import { fetch } from 'undici';
import { sleep } from '../shared/index.js';
import { AppError } from '../shared/index.js';
import { priceMatches } from '../shared/index.js';
import { scanWindow } from '../shared/scan-window.js';
const money=n=>new Intl.NumberFormat('vi-VN').format(Number(n))+'đ';
export const telegramBotKey=cfg=>createHash('sha256').update(cfg.telegramToken||'').digest('hex').slice(0,20);
export function alertText(p) {
 if(p.kind==='reminder')return `🔥 GIÁ NGON VẪN CÒN!\n\n💰 ${money(p.variation.price)}\n🎨 ${String(p.variation.name).slice(0,180)}\n\n📦 ${String(p.name).slice(0,120)}`;
 const variants=[...new Map([p.variation,...(p.top||[])].filter(v=>priceMatches(v.price,p.min,p.max)).map(v=>[v.id??v.name,v])).values()].sort((a,b)=>a.price-b.price);
 const matching=variants.length?variants:[p.variation];
 return `🔻 ${String(p.name).slice(0,180)}\n\n🎨 Các phân loại đạt giá:\n${matching.slice(0,3).map(v=>'• '+String(v.name).slice(0,100)+': '+money(v.price)).join('\n')}\n\n🏷 Giá chỉ từ: ${money(matching[0].price)}${p.variation.priceKind==='coupon'?'\n'+String(p.variation.offer||'Giá có ưu đãi theo phiên quét').slice(0,100):''}\n\nXu và ưu đãi bổ sung tùy tài khoản.`;
}
// Telegram entity offsets use UTF-16, as do JavaScript string offsets.
export function alertEntities(text){
 const entities=[];let offset=0;
 for(const line of text.split('\n')){if(offset===0||line.startsWith('💰 ')||line.startsWith('🎨 ')||line.startsWith('🏷 '))entities.push({type:'bold',offset,length:line.length});else if(line.startsWith('• ')){const price=line.lastIndexOf(': ');if(price>=0)entities.push({type:'bold',offset:offset+price+2,length:line.length-price-2});}else if(line.startsWith('Xu và '))entities.push({type:'italic',offset,length:line.length});offset+=line.length+1;}
 return entities.filter(e=>e.length>0&&e.offset+e.length<=text.length);
}
export class TelegramService {
 constructor(cfg,fetcher=fetch) {this.cfg=cfg;this.fetcher=fetcher;this.lastSend=0;}
 async call(method,body={}) {
  const response=await this.fetcher(`https://api.telegram.org/bot${this.cfg.telegramToken}/${method}`,{method:'POST',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json();
  if(!data.ok){const e=new AppError('TELEGRAM_ERROR',`Telegram: ${data.description||response.status}`,422);e.retryMs=(data.parameters?.retry_after||30)*1000;e.permanent=[400,401,403].includes(response.status);throw e;}
  return data.result;
 }
 async identity(){const bot=await this.call('getMe');if(!bot.is_bot||!/^\w+bot$/i.test(bot.username||''))throw new AppError('TELEGRAM_ERROR','Bot Telegram không hợp lệ.');return {username:bot.username};}
 async discoverChats(){
  const updates=await this.call('getUpdates',{limit:100,timeout:0});const chats=new Map();
  for(const u of updates){const c=u.message?.chat??u.channel_post?.chat;if(!c||!['private','group','supergroup','channel'].includes(c.type))continue;const id=String(c.id);chats.set(id,{id,label:String(c.title||[c.first_name,c.last_name].filter(Boolean).join(' ')||c.username||id).slice(0,150),type:c.type});}
  return [...chats.values()];
 }
 async pairedChat(code,username){
  const updates=await this.call('getUpdates',{limit:100,timeout:0,allowed_updates:['message']});
  const messages=updates.map(u=>u.message).filter(m=>{
   if(m?.chat?.type!=='private'||typeof m.text!=='string')return false;
   const match=m.text.trim().match(/^\/start(?:@([A-Za-z0-9_]+))?\s+(\S+)$/);
   return match?.[2]===code&&(!match[1]||(username&&match[1].toLowerCase()===username.toLowerCase()));
  });return messages.at(-1)?.chat?.id;
 }
 async test(){if(!this.cfg.telegramToken||!this.cfg.chatId)throw new AppError('TELEGRAM_ERROR','Kết nối Telegram trước khi gửi thử.');return this.call('sendMessage',{chat_id:this.cfg.chatId,text:'✅ Lazada Price Hunter đã kết nối. Đây là tin nhắn thử; chưa có cảnh báo giá.'});}
 async send(payload,valid=async()=>true,chatId=this.cfg.chatId) {
  if(!this.cfg.telegramToken||!this.cfg.chatId) throw new Error('Chưa cấu hình Telegram. Cảnh báo đã được lưu để gửi sau.');
  await sleep(Math.max(0,this.lastSend+this.cfg.telegramInterval-Date.now())); this.lastSend=Date.now();
  if(!await valid())return null;
  const link='\n\n'+(payload.kind==='reminder'?'🔗 ':'🛒 Mua ngay: ')+(payload.affiliateUrl||payload.variation.url);
  const text=alertText(payload).slice(0,Math.max(0,3900-link.length))+link;
  if(payload.kind!=='reminder'&&payload.imageUrl&&text.length<=1024){
   try{return (await this.call('sendPhoto',{chat_id:chatId,photo:payload.imageUrl,caption:text,caption_entities:alertEntities(text),show_caption_above_media:false})).message_id;}
   catch(error){if(!error.permanent||!/failed to get|wrong (?:file|type|remote)|invalid.*(?:photo|file|url)|photo.*invalid|image_process_failed|webpage_(?:curl_failed|media_empty)/i.test(error.message))throw error;if(!await valid())return null;}
  }
  return (await this.call('sendMessage',{chat_id:chatId,text,entities:alertEntities(text),link_preview_options:{is_disabled:true}})).message_id;
 }
}
export class AlertService {
 constructor(db,telegram){this.db=db;this.telegram=telegram;this.running=false;this.active=null;this.error=null;}
 async reserve(product,v,top,elapsed,db=this.db,scanToken=null) {
  if(v.available!==true||v.stockStatus!=='IN_STOCK')return null;
  const payload={name:product.name,imageUrl:product.image_url||v.imageUrl||null,store:product.source_store_name,min:product.min_price,max:product.max_price,affiliateUrl:product.affiliate_url||null,variation:v,top:[...top],elapsed,detectedAt:new Date().toISOString()};
  return db.one(`WITH previous AS (SELECT payload->>'saleEpisode' AS episode FROM alert_watch WHERE product_id=$1 AND variation_key=$2),
   confirmed AS (INSERT INTO alert_watch(product_id,variation_key,price,payload,scan_token,last_sent_at)
   VALUES($1,$2,$3,$4::jsonb||jsonb_build_object('saleEpisode',COALESCE((SELECT COALESCE(episode,'legacy') FROM previous),$6)),$5,NULL)
   ON CONFLICT(product_id,variation_key) DO UPDATE SET price=EXCLUDED.price,payload=EXCLUDED.payload,scan_token=EXCLUDED.scan_token,confirmed_at=now(),
   last_sent_at=CASE WHEN alert_watch.price=EXCLUDED.price THEN alert_watch.last_sent_at ELSE EXCLUDED.last_sent_at END,
   pending_alert_id=CASE WHEN alert_watch.price=EXCLUDED.price THEN alert_watch.pending_alert_id ELSE NULL END
   RETURNING product_id,payload)
   INSERT INTO alerts(product_id,variation_key,price,fingerprint,payload)
   SELECT $1,$2,$3,concat($1::text,':',$2::text,':',$3::text,CASE WHEN payload->>'saleEpisode'='legacy' THEN '' ELSE ':'||(payload->>'saleEpisode') END),payload FROM confirmed
   ON CONFLICT(fingerprint) DO NOTHING RETURNING id`,[product.id,v.id,v.price,JSON.stringify(payload),scanToken,randomUUID()]);
 }
 async scheduleReminder(){
  if(!this.db.transaction)return;
  await this.db.transaction(async tx=>{
   const w=await tx.one(`SELECT w.* FROM alert_watch w JOIN products p ON p.id=w.product_id
    WHERE p.status='ACTIVE' AND NOT p.telegram_draft AND p.error_code IS NULL AND p.last_scan_token=w.scan_token
    AND NOT EXISTS(SELECT 1 FROM settings WHERE key='lazada_blocked')
    AND w.last_sent_at IS NOT NULL AND w.last_sent_at<=now()-interval '30 seconds'
    AND w.confirmed_at>=w.last_sent_at+interval '30 seconds'
      AND w.payload->'variation'->>'stockStatus'='IN_STOCK' AND w.payload->'variation'->>'available'='true'
    AND (p.min_price IS NOT NULL OR p.max_price IS NOT NULL)
    AND (p.min_price IS NULL OR w.price>=p.min_price) AND (p.max_price IS NULL OR w.price<=p.max_price)
    AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.product_id=w.product_id AND a.variation_key=w.variation_key AND a.price=w.price AND a.status IN ('PENDING','RUNNING'))
    AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=w.pending_alert_id AND a.status IN ('PENDING','RUNNING','FAILED'))
    ORDER BY w.last_sent_at LIMIT 1 FOR UPDATE OF w SKIP LOCKED`);
   if(!w)return;const payload={...w.payload,kind:'reminder'};
   const a=await tx.one(`INSERT INTO alerts(product_id,variation_key,price,fingerprint,payload)
    VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(fingerprint) DO NOTHING RETURNING id`,[w.product_id,w.variation_key,w.price,`reminder:${w.product_id}:${w.variation_key}:${w.price}:${new Date(w.last_sent_at).getTime()}:${new Date(w.confirmed_at).getTime()}`,JSON.stringify(payload)]);
   if(a)await tx.query('UPDATE alert_watch SET pending_alert_id=$3 WHERE product_id=$1 AND variation_key=$2',[w.product_id,w.variation_key,a.id]);
  });
 }
 async reminderValid(alert){
  const w=await this.db.one(`SELECT w.price,w.scan_token,w.confirmed_at,w.payload,p.last_scan_token,p.status,p.error_code,p.min_price,p.max_price,
   EXISTS(SELECT 1 FROM settings WHERE key='lazada_blocked') AS blocked
   FROM alert_watch w JOIN products p ON p.id=w.product_id WHERE w.product_id=$1 AND w.variation_key=$2`,[alert.product_id,alert.variation_key]);
  return Boolean(w&&!w.blocked&&w.status==='ACTIVE'&&!w.error_code&&w.payload?.saleEpisode===alert.payload?.saleEpisode&&w.payload?.variation?.available===true&&w.payload?.variation?.stockStatus==='IN_STOCK'&&w.scan_token===w.last_scan_token&&Number(w.price)===Number(alert.price)&&priceMatches(Number(w.price),w.min_price,w.max_price));
 }
 async tick(){
  if(scanWindow().active)return;
  if(this.active)return;
  if(!this.reminderScheduleAt||Date.now()-this.reminderScheduleAt>=1000){await this.scheduleReminder();this.reminderScheduleAt=Date.now();}
  const token=randomUUID();
  const alert=await this.db.one(`WITH candidate AS (SELECT id FROM alerts WHERE status='PENDING' AND available_at<=now() ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE alerts a SET status='RUNNING',lease_token=$1,lease_until=now()+interval '60 seconds',attempts=attempts+1 FROM candidate c WHERE a.id=c.id RETURNING a.*`,[token]);
  if(!alert)return;
  this.active=alert.id;
  let lost=false;const heartbeat=setInterval(()=>{this.db.query("UPDATE alerts SET lease_until=now()+interval '60 seconds' WHERE id=$1 AND lease_token=$2",[alert.id,token]).then(r=>{if(!r.rowCount)lost=true;}).catch(()=>{lost=true;});},15000);heartbeat.unref();
  try {
   // Read the latest chosen link, including removal, for queued alerts and reminders.
   const product=await this.db.one('SELECT affiliate_url,image_url FROM products WHERE id=$1',[alert.product_id]);
   alert.payload={...alert.payload,affiliateUrl:product?.affiliate_url||null,imageUrl:alert.payload.imageUrl||product?.image_url||null};
   const botKey=telegramBotKey(this.telegram.cfg);
   await this.db.transaction(async tx=>{
    const count=await tx.one('SELECT count(*) AS count FROM alert_deliveries WHERE alert_id=$1',[alert.id]);if(Number(count.count))return;
    const recipients=(await tx.query('SELECT chat_id,active FROM telegram_subscribers WHERE bot_key=$1',[botKey])).rows;
    if(!recipients.length&&this.telegram.cfg.chatId)recipients.push({chat_id:String(this.telegram.cfg.chatId),active:true});
    for(const r of recipients.filter(r=>r.active))await tx.query('INSERT INTO alert_deliveries(alert_id,chat_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[alert.id,r.chat_id]);
   });
   const deliveries=(await this.db.query("SELECT chat_id FROM alert_deliveries WHERE alert_id=$1 AND status='PENDING' ORDER BY chat_id",[alert.id])).rows;
   for(const d of deliveries){if(lost)throw new AppError('LEASE_LOST','Lượt gửi đã hết quyền xử lý.');
    const valid=async()=>{if(lost||telegramBotKey(this.telegram.cfg)!==botKey)return false;const member=await this.db.one('SELECT active FROM telegram_subscribers WHERE bot_key=$1 AND chat_id=$2',[botKey,d.chat_id]);return member?.active!==false&&await this.reminderValid(alert);};
    try{const id=await this.telegram.send(alert.payload,valid,d.chat_id);await this.db.query("UPDATE alert_deliveries SET status=$3,message_id=$4,sent_at=CASE WHEN $3='SENT' THEN now() ELSE NULL END WHERE alert_id=$1 AND chat_id=$2",[alert.id,d.chat_id,id==null?'SKIPPED':'SENT',id]);}
    catch(e){if(!e.permanent)throw e;await this.db.query("UPDATE alert_deliveries SET status='FAILED',error_message=$3 WHERE alert_id=$1 AND chat_id=$2",[alert.id,d.chat_id,String(e.message).slice(0,250)]);if(/blocked|deactivated|chat not found/i.test(e.message))await this.db.query('UPDATE telegram_subscribers SET active=false WHERE bot_key=$1 AND chat_id=$2',[botKey,d.chat_id]);}
   }
   if(lost)throw new AppError('LEASE_LOST','Lượt gửi đã hết quyền xử lý.');
   const summary=await this.db.one("SELECT count(*) FILTER(WHERE status='SENT') AS sent,count(*) FILTER(WHERE status='FAILED') AS failed,max(message_id) AS message_id FROM alert_deliveries WHERE alert_id=$1",[alert.id]);
   const status=Number(summary.sent)?'SENT':Number(summary.failed)?'FAILED':'CANCELLED';
   await this.db.transaction(async tx=>{const sent=await tx.query("UPDATE alerts SET status=$3,sent_at=CASE WHEN $3='SENT' THEN now() ELSE NULL END,message_id=$4,lease_token=NULL,lease_until=NULL WHERE id=$1 AND lease_token=$2",[alert.id,token,status,summary.message_id]);if(sent.rowCount&&status==='SENT')await tx.query("UPDATE alert_watch SET last_sent_at=now(),pending_alert_id=NULL WHERE product_id=$1 AND variation_key=$2 AND price=$3 AND payload->>'saleEpisode' IS NOT DISTINCT FROM $4",[alert.product_id,alert.variation_key,alert.price,alert.payload.saleEpisode??null]);});this.error=status==='FAILED'?'Không gửi được cảnh báo đến người nhận.':null;
  }
  catch(e){if(e.code==='LEASE_LOST'||lost)return;this.error=e.message; await this.db.query("UPDATE alerts SET status=$3,available_at=now()+($4::int*interval '1 millisecond'),lease_token=NULL,lease_until=NULL,error_message=$5 WHERE id=$1 AND lease_token=$2",[alert.id,token,e.permanent?'FAILED':'PENDING',Math.min(e.retryMs||Math.max(1000,2**Math.min(alert.attempts,8)*1000),300000),String(e.message).slice(0,250)]);}
  finally{clearInterval(heartbeat);this.active=null;}
 }
 async run(){this.running=true;while(this.running){try{await this.tick();}catch(e){this.error='Không truy cập được cơ sở dữ liệu cảnh báo.';}await sleep(150);}}
 stop(){this.running=false;}
}
