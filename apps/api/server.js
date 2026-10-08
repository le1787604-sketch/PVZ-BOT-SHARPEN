import express from 'express';
import { randomBytes,createHmac,timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from '../../packages/database/index.js';
import { DurableQueue } from '../../packages/queue/index.js';
import { HttpSession,LazadaAdapter,decryptCookie,encryptCookie } from '../../packages/lazada/index.js';
import { CookiePool } from '../../packages/lazada/cookie-pool.js';
import { BrowserLazadaAdapter } from '../../packages/lazada/browser.js';
import { ScriptLazadaAdapter } from '../../packages/lazada/script-adapter.js';
import { TelegramService,AlertService } from '../../packages/telegram/index.js';
import { TelegramMenu } from '../../packages/telegram/menu.js';
import { ResourceGuard,ScanWorker,ScanScheduler,StoreDiscoveryService } from '../../packages/scanner/index.js';
import { config,AppError,productSchema,productEditSchema,storeSchema,boundsSchema,lazadaUrl } from '../../packages/shared/index.js';
const webRoot=fileURLToPath(new URL('../web/',import.meta.url));
const safeEqual=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
export function createApp({db,cfg,scheduler,adapter,alerts,menu=null,ready=()=>true}) {
 const app=express();app.disable('x-powered-by');app.set('trust proxy',1);app.use(express.json({limit:'16kb'}));
 app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'"});next();});
 app.get('/healthz',(req,res)=>res.json({ok:true}));
 app.get('/readyz',(req,res)=>res.status(ready()?200:503).json({ok:ready(),revision:process.env.RENDER_GIT_COMMIT?.slice(0,7)||null}));
 const key=cfg.adminToken||randomBytes(32).toString('hex');let loginAttempts=0,loginWindow=Date.now();
 const sign=s=>createHmac('sha256',key).update(s).digest('hex');
 app.post('/api/login',(req,res)=>{
  if(Date.now()-loginWindow>60000){loginWindow=Date.now();loginAttempts=0;}
  if(++loginAttempts>20)return res.status(429).json({error:'Thử lại sau một phút.'});
  if(!cfg.adminToken||!safeEqual(String(req.body.token||''),cfg.adminToken))return res.status(401).json({error:'Mã quản trị không đúng hoặc chưa cấu hình ADMIN_TOKEN.'});
  const exp=String(Date.now()+12*3600000);res.cookie('hunter',`${exp}.${sign(exp)}`,{httpOnly:true,sameSite:'strict',secure:req.secure,maxAge:12*3600000,path:'/'});res.json({ok:true});
 });
 app.post('/api/logout',(req,res)=>{res.clearCookie('hunter',{path:'/'});res.json({ok:true});});
 app.use('/api',(req,res,next)=>{
  const value=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('hunter='))?.slice(7)||'';
  const [expiry,signature]=value.split('.');
  if(!expiry||Number(expiry)<Date.now()||!safeEqual(signature,sign(expiry)))return res.status(401).json({error:'Vui lòng đăng nhập bằng mã quản trị.'});
  // Same-site cookies plus Origin checks keep administrative writes off third-party sites.
  if(!['GET','HEAD'].includes(req.method)&&req.headers.origin){try{if(new URL(req.headers.origin).host!==req.get('host'))return res.status(403).json({error:'Nguồn yêu cầu không hợp lệ.'});}catch{return res.sendStatus(403);}}
  if(!ready())return res.status(503).json({error:'Chưa kết nối cơ sở dữ liệu. Kiểm tra DATABASE_URL trên máy chủ.'});next();
 });
 let telegramHealth=null,telegramHealthTask=null;
 async function checkTelegramHealth(){
  if(!cfg.telegramToken||!cfg.chatId)return {state:'missing',message:'Chưa kết nối'};
  const identity=cfg.telegramToken+':'+cfg.chatId;
  if(telegramHealth?.identity===identity&&Date.now()-telegramHealth.at<60000)return telegramHealth.result;
  if(telegramHealthTask)return telegramHealthTask;
  telegramHealthTask=(async()=>{let result;try{const [bot]=await Promise.all([alerts.telegram.identity(),alerts.telegram.call('getChat',{chat_id:cfg.chatId})]);result={state:'ok',message:'Bot phản hồi bình thường',username:bot.username,checkedAt:new Date().toISOString()};}catch{result={state:'error',message:'Không kiểm tra được bot hoặc nơi nhận. Thử lại / kiểm tra mã bot.',checkedAt:new Date().toISOString()};}telegramHealth={identity,at:Date.now(),result};return result;})();
  try{return await telegramHealthTask;}finally{telegramHealthTask=null;}
 }
 app.get('/api/status',async(req,res)=>{
  const [dashboard,health,telegram]=await Promise.all([db.dashboard(),db.one(`SELECT (SELECT created_at FROM scan_history WHERE status='SUCCESS' ORDER BY created_at DESC LIMIT 1) AS last_scan_success,(SELECT status FROM scan_history ORDER BY created_at DESC LIMIT 1) AS latest_scan_status,(SELECT created_at FROM scan_history ORDER BY created_at DESC LIMIT 1) AS latest_scan_at,(SELECT min(next_scan_at) FROM products WHERE status='ACTIVE') AS next_scan_at,(SELECT sent_at FROM alerts WHERE status='SENT' ORDER BY sent_at DESC LIMIT 1) AS last_telegram_sent,(SELECT value FROM settings WHERE key='telegram_last_test') AS last_telegram_test`),checkTelegramHealth()]);
  const traffic=adapter.session.traffic?.status(),state=scheduler.status();
  const healthState=traffic?.verifyRequired||traffic?.blocked==='AUTH_ERROR'?'VERIFY_REQUIRED':traffic?.blocked?'CHALLENGED':state.error||state.pressure||traffic?.loggingError||traffic?.metrics.errorRate>.2||alerts.error?'DEGRADED':'HEALTHY';
  res.json({...state,...dashboard,browser:adapter.status?.(),scanEngine:cfg.scanEngine,serverTime:Date.now(),health,healthState,lazadaTraffic:traffic,productCache:adapter.cache?.status(),scanOptimization:adapter.optimization,telegramHealth:telegram,telegramMenu:menu?.status(),telegramConfigured:Boolean(cfg.telegramToken&&cfg.chatId),telegramError:alerts.error,cookieConfigured:Boolean(adapter.session.cookie)});
 });
 app.get('/api/lazada/requests',async(req,res)=>res.json((await db.query('SELECT created_at,kind,item_id,sku_id,http_status,response_bytes,latency_ms,outcome FROM lazada_requests ORDER BY id DESC LIMIT 30')).rows));
 app.get('/api/products',async(req,res)=>{
  const page=Math.max(1,Math.min(Number(req.query.page)||1,1000000));
  const rows=(await db.query(`SELECT p.id,p.name,p.affiliate_url,COALESCE(p.fetch_url,p.normalized_url) AS normalized_url,p.min_price,p.max_price,p.scan_interval,p.lowest_price,p.lowest_variation,p.top3,p.last_scan_at,p.last_scan_duration,p.last_scan_started_at,p.last_attempt_at,p.last_attempt_duration,p.next_scan_at,p.status,p.source,p.source_store_name,p.error_code,p.error_message,p.consecutive_errors,p.last_status,p.priority,(SELECT j.status FROM jobs j WHERE j.kind='SCAN' AND j.ref_id=p.id AND j.status IN ('PENDING','RUNNING') LIMIT 1) AS job_status FROM products p WHERE NOT p.telegram_draft ORDER BY p.created_at DESC,p.id DESC LIMIT 50 OFFSET $1`,[(page-1)*50])).rows;
  res.json({products:rows,page});
 });
 app.post('/api/products',async(req,res)=>{
  const p=productSchema.parse(req.body);const canonical=await adapter.resolveProduct(p.url);const product=await db.upsertProduct({...p,lazada_product_id:canonical.id,normalized_url:canonical.url,fetch_url:canonical.fetchUrl});
  await new DurableQueue(db).enqueue('SCAN',product.id,1);res.status(202).json(product);
 });
 app.patch('/api/products/:id',async(req,res)=>{
  const p=productEditSchema.parse(req.body);const id=validId(req.params.id);
  const row=await db.one('UPDATE products SET min_price=$2,max_price=$3,scan_interval=$4,affiliate_url=CASE WHEN $5::boolean THEN $6 ELSE affiliate_url END,next_scan_at=now()+($4::int*interval \'1 second\'),updated_at=now() WHERE id=$1 RETURNING id',[id,p.min_price??null,p.max_price??null,p.scan_interval,p.affiliate_url!==undefined,p.affiliate_url??null]);
  if(!row)throw new AppError('NOT_FOUND','Không tìm thấy sản phẩm.',404);res.json({ok:true});
 });
 app.post('/api/products/:id/scan',async(req,res)=>{
  const id=validId(req.params.id);const p=await db.product(id);if(!p)throw new AppError('NOT_FOUND','Không tìm thấy sản phẩm.',404);
  if(scheduler.blocked||p.status==='BLOCKED')throw new AppError('BLOCKED','Cần cập nhật cookie và tiếp tục quét trước.');
  if(p.status==='PAUSED')throw new AppError('PAUSED','Hãy bật theo dõi sản phẩm trước.');
  await new DurableQueue(db).enqueue('SCAN',id,1);res.status(202).json({ok:true});
 });
 app.post('/api/products/:id/toggle',async(req,res)=>{
  const id=validId(req.params.id);const p=await db.one("UPDATE products SET status=CASE WHEN status='PAUSED' THEN 'ACTIVE' ELSE 'PAUSED' END,next_scan_at=now() WHERE id=$1 RETURNING status",[id]);
  if(!p)throw new AppError('NOT_FOUND','Không tìm thấy sản phẩm.',404);res.json(p);
 });
 app.delete('/api/products/:id',async(req,res)=>{
  const id=validId(req.params.id);await db.query("DELETE FROM jobs WHERE kind='SCAN' AND ref_id=$1",[id]);await db.query('DELETE FROM products WHERE id=$1',[id]);res.json({ok:true});
 });
 app.get('/api/products/:id/history',async(req,res)=>res.json((await db.query('SELECT price,created_at FROM price_history WHERE product_id=$1 ORDER BY created_at DESC LIMIT 100',[validId(req.params.id)])).rows));
 app.post('/api/stores/resolve',async(req,res)=>{const {url}=lazadaUrl(String(req.body.url),'store');res.json(await adapter.resolveStore(url));});
 app.post('/api/stores',async(req,res)=>{
  const p=storeSchema.parse(req.body);const {url}=lazadaUrl(p.url,'store');
  const cached=adapter.stores.get(url);if(!cached||cached.expires<Date.now())throw new AppError('STORE_EXPIRED','Kiểm tra lại link cửa hàng trước khi lưu.');const s=cached.store;
  const row=await db.one('INSERT INTO store_discovery(store_url,store_id,store_name,keyword,min_price,max_price,scan_interval) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[url,s.id,s.name,p.keyword,p.min_price??null,p.max_price??null,p.scan_interval]);
  await new DurableQueue(db).enqueue('DISCOVERY',row.id,5);res.status(202).json(row);
 });
 app.get('/api/stores',async(req,res)=>res.json((await db.query('SELECT id,store_name,keyword,status,found_count,added_count,duplicate_count,completed_at,error_message FROM store_discovery ORDER BY id DESC LIMIT 20')).rows));
 app.get('/api/alerts',async(req,res)=>res.json((await db.query('SELECT id,product_id,variation_key,price,status,sent_at,error_message FROM alerts ORDER BY id DESC LIMIT 50')).rows));
 app.post('/api/alerts/retry',async(req,res)=>{await db.transaction(async tx=>{await tx.query("UPDATE alert_deliveries SET status='PENDING',error_message=NULL WHERE status='FAILED' AND alert_id IN (SELECT id FROM alerts WHERE status='FAILED')");await tx.query("UPDATE alerts SET status='PENDING',available_at=now(),error_message=NULL WHERE status='FAILED'");});res.status(202).json({ok:true});});
 const encryptionKey=()=>{const key=process.env.ENCRYPTION_KEY||'';if(!/^[a-f0-9]{64}$/i.test(key))throw new AppError('ENCRYPTION_REQUIRED','Chưa thiết lập khóa bảo vệ thông tin kết nối.');return key;};
 const readTelegram=async name=>{const row=await db.one('SELECT value FROM settings WHERE key=$1',[name]);return row?{row,data:JSON.parse(decryptCookie(row.value,encryptionKey()))}:null;};
 const telegramView=d=>({active:true,username:d.username,url:'https://t.me/'+d.username,chats:d.chats||[],selectedChatId:d.chatId||((d.chats||[]).length===1?d.chats[0].id:''),saved:Boolean(d.saved),revision:d.revision,warning:d.warning||''});
 const stageTelegram=async token=>{
  const service=new TelegramService({...cfg,telegramToken:token},alerts.telegram.fetcher),bot=await service.identity();let chats=[],warning='';
  try{if(cfg.telegramToken!==token||!cfg.chatId)chats=await service.discoverChats();}catch{warning='Chưa tự tìm được nơi nhận. Bạn có thể nhập Chat ID bên dưới.';}
  const saved=await readTelegram('telegram_config');
  if(saved?.data.token===token&&saved.data.chatId&&!chats.some(c=>c.id===String(saved.data.chatId)))chats.push({id:String(saved.data.chatId),label:saved.data.chatLabel||'Nơi nhận đã lưu',type:'saved'});
  const d={token,username:bot.username,chats,warning,revision:randomBytes(16).toString('hex')};
  await db.query("INSERT INTO settings(key,value) VALUES('telegram_draft',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[encryptCookie(JSON.stringify(d),encryptionKey())]);return telegramView(d);
 };
 app.post('/api/telegram/connect',async(req,res)=>{
  const token=typeof req.body.token==='string'?req.body.token.trim():'';if(!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token))throw new AppError('INVALID_TOKEN','Mã bot Telegram không hợp lệ.');
  res.json(await stageTelegram(token));
 });
 app.get('/api/telegram/settings',async(req,res)=>{
  const draft=await readTelegram('telegram_draft');if(draft)return res.json(telegramView(draft.data));
  const saved=await readTelegram('telegram_config');if(saved){const d=saved.data;if(!d.username)d.username=(await new TelegramService({...cfg,telegramToken:d.token},alerts.telegram.fetcher).identity()).username;return res.json(telegramView({...d,saved:true,chats:[{id:String(d.chatId),label:d.chatLabel||'Nơi nhận đã lưu'}]}));}
  const legacy=await readTelegram('telegram_pairing');if(legacy)return res.json(await stageTelegram(legacy.data.token));
  res.json({active:false});
 });
 app.post('/api/telegram/discover',async(req,res)=>{
  const draft=await readTelegram('telegram_draft');if(!draft)throw new AppError('TELEGRAM_REQUIRED','Dán mã bot và bấm Kết nối trước.');
  res.json(await stageTelegram(draft.data.token));
 });
 app.post('/api/telegram/save',async(req,res)=>{
  const draft=await readTelegram('telegram_draft');if(!draft||draft.data.revision!==req.body.revision)throw new AppError('TELEGRAM_CHANGED','Thông tin kết nối đã thay đổi. Mở lại bảng kết nối.');
  const chatId=String(req.body.chatId||'').trim();if(!/^-?\d{1,20}$/.test(chatId))throw new AppError('RECIPIENT_REQUIRED','Chọn nơi nhận hoặc nhập Chat ID trước khi lưu.');
  const d=draft.data,service=new TelegramService({...cfg,telegramToken:d.token},alerts.telegram.fetcher);let chat;
  try{chat=await service.call('getChat',{chat_id:chatId});}catch{throw new AppError('RECIPIENT_REQUIRED','Bot chưa truy cập được nơi nhận này. Kiểm tra Chat ID và mở cuộc trò chuyện với bot.');}
  if(String(chat.id)!==chatId||chatId===d.token.split(':')[0])throw new AppError('RECIPIENT_REQUIRED','Chọn cuộc trò chuyện của bạn hoặc nhóm nhận tin.');
  const chatLabel=String(chat.title||[chat.first_name,chat.last_name].filter(Boolean).join(' ')||chat.username||chatId).slice(0,150),value=encryptCookie(JSON.stringify({token:d.token,username:d.username,chatId,chatLabel}),encryptionKey());
  await db.transaction(async tx=>{const current=await tx.one("SELECT value FROM settings WHERE key='telegram_draft' FOR UPDATE");if(current?.value!==draft.row.value)throw new AppError('TELEGRAM_CHANGED','Thông tin kết nối đã thay đổi. Mở lại bảng kết nối.');await tx.query("INSERT INTO settings(key,value) VALUES('telegram_config',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[value]);await tx.query("DELETE FROM settings WHERE key IN ('telegram_draft','telegram_pairing')");});
  cfg.telegramToken=d.token;cfg.chatId=chatId;alerts.telegram.cfg=cfg;alerts.error=null;
  res.json(telegramView({...d,chatId,chats:[{id:chatId,label:chatLabel}],saved:true,revision:undefined}));
 });
 app.post('/api/telegram/test',async(req,res)=>{try{await alerts.telegram.test();await db.query("INSERT INTO settings(key,value) VALUES('telegram_last_test',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[new Date().toISOString()]);alerts.error=null;res.json({ok:true});}catch(e){alerts.error=e.message;throw e;}});
 function validateCookie(value){
  if(typeof value!=='string'||!value.trim()||value.length>12000||/[\r\n]/.test(value)||!value.includes('='))throw new AppError('INVALID_COOKIE','Cookie không hợp lệ.');
  if(!/^[a-f0-9]{64}$/i.test(process.env.ENCRYPTION_KEY||''))throw new AppError('ENCRYPTION_REQUIRED','Thiết lập ENCRYPTION_KEY trước khi lưu cookie.');
 }
 app.get('/api/cookies',async(req,res)=>res.json({cookies:adapter.cookiePool?.publicList()||[],blocked:Boolean(scheduler.blocked||adapter.session.traffic?.blocked)}));
 app.post('/api/cookies',async(req,res)=>{
  validateCookie(req.body.cookie);const label=String(req.body.label||'Phiên Lazada').trim();
  if(!label||label.length>60)throw new AppError('INVALID_LABEL','Tên cookie cần từ 1 đến 60 ký tự.');
  res.json({cookies:await adapter.cookiePool.add(label,req.body.cookie.trim())});
 });
 app.patch('/api/cookies/:id',async(req,res)=>{
  if(req.body.cookie!==undefined){
   validateCookie(req.body.cookie);await scheduler.withPolicy(async()=>{await Promise.allSettled([...scheduler.tasks]);await adapter.cookiePool.replace(validId(req.params.id),req.body.cookie.trim());if(String(adapter.cookiePool.entries[0]?.id)===req.params.id){adapter.session.cookie=req.body.cookie.trim();await db.query("INSERT INTO settings(key,value) VALUES('lazada_cookie',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[encryptCookie(req.body.cookie.trim(),process.env.ENCRYPTION_KEY)]);}adapter.stores.clear();adapter.cache.clear();await scheduler.resumeState();});return res.json({ok:true});
  }
  if(typeof req.body.enabled!=='boolean')throw new AppError('INVALID_COOKIE','Trạng thái cookie không hợp lệ.');
  await adapter.cookiePool.setEnabled(validId(req.params.id),req.body.enabled);adapter.cache.clear();res.json({ok:true});
 });
 app.post('/api/cookie',async(req,res)=>{
  validateCookie(req.body.cookie);
  const encrypted=encryptCookie(req.body.cookie,process.env.ENCRYPTION_KEY);
  await scheduler.withPolicy(async()=>{
   await Promise.allSettled([...scheduler.tasks]);
   await adapter.cookiePool?.replacePrimary(req.body.cookie);
   await db.query("INSERT INTO settings(key,value) VALUES('lazada_cookie',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[encrypted]);adapter.session.cookie=req.body.cookie;adapter.stores.clear();adapter.cache.clear();await scheduler.resumeState();
  });res.json({ok:true});
 });
 app.post('/api/resume',async(req,res)=>{await adapter.confirmManualVerification?.();await scheduler.resume();res.json({ok:true});});
 app.use(express.static(webRoot,{index:'index.html'}));
 app.use((error,req,res,next)=>{
  if(error.name==='ZodError')return res.status(422).json({error:error.issues.map(i=>i.message).join(' ')});
  if(error instanceof AppError)return res.status(error.status).json({error:error.message,code:error.code});
  if(error.type==='entity.too.large')return res.status(413).json({error:'Dữ liệu quá lớn.'});
  console.error('Request failed:',error.code||error.name);res.status(500).json({error:'Không thể xử lý yêu cầu. Hãy thử lại.'});
 });return app;
}
function validId(value){if(!/^\d+$/.test(String(value))||Number(value)<1)throw new AppError('INVALID_ID','Mã sản phẩm không hợp lệ.');return value;}
export async function main(){
 const cfg=config();let initialized=false,closing=false,menuTask=null;
 const db=Database.open(cfg),queue=new DurableQueue(db),session=new HttpSession(cfg,decryptCookie(process.env.LAZADA_COOKIE_ENCRYPTED,process.env.ENCRYPTION_KEY));
 const adapter=cfg.scanEngine==='browser-script'?new ScriptLazadaAdapter(session):cfg.scanEngine==='browser'?new BrowserLazadaAdapter(session):new LazadaAdapter(session),alerts=new AlertService(db,new TelegramService(cfg));
 const cookiePool=new CookiePool(db,session,process.env.ENCRYPTION_KEY);if(cfg.scanEngine!=='browser')adapter.cookiePool=cookiePool;
 const menu=new TelegramMenu(db,alerts.telegram,adapter);
 const worker=new ScanWorker(db,adapter,alerts,cfg),discovery=new StoreDiscoveryService(db,queue,adapter),scheduler=new ScanScheduler(db,queue,worker,discovery,cfg);
 const app=createApp({db,cfg,scheduler,adapter,alerts,menu,ready:()=>initialized});
 const server=app.listen(Number(process.env.PORT||3000),process.env.HOST||'0.0.0.0',()=>console.log('Price Hunter is listening.'));
 server.keepAliveTimeout=65000;
 if(!cfg.databaseUrl||!cfg.adminToken){console.error('Configure DATABASE_URL and ADMIN_TOKEN before starting workers.');}
 else {
  const initialize=async()=>{while(!closing&&!initialized){try{await db.migrate();
   const policy=(await db.query("SELECT key,value FROM settings WHERE key IN ('lazada_blocked','lazada_cooldown_until','lazada_circuit')")).rows;
   session.traffic.blocked=policy.find(p=>p.key==='lazada_blocked')?.value||null;
   session.traffic.cooldownUntil=Number(policy.find(p=>p.key==='lazada_cooldown_until')?.value)||0;
   const savedCircuit=policy.find(p=>p.key==='lazada_circuit');
   const circuit=savedCircuit?JSON.parse(savedCircuit.value):{};
   session.traffic.circuit=session.traffic.blocked?'OPEN':'CLOSED';
   session.traffic.probeAttempts=Number(circuit.probeAttempts)||0;
   session.traffic.verifyRequired=Boolean(session.traffic.blocked)||Boolean(circuit.verifyRequired);
   session.traffic.probeAt=circuit.circuit==='HALF_OPEN'?Date.now()+cfg.lazadaCircuitCooldown:Number(circuit.probeAt)||Date.now()+cfg.lazadaCircuitCooldown;
   const totals=await db.one('SELECT * FROM lazada_metrics WHERE id=1');
   session.traffic.metrics={total:Number(totals.total),success:Number(totals.success),challenges:Number(totals.challenges),http429:Number(totals.http429),http5xx:Number(totals.http5xx),networkErrors:Number(totals.network_errors),authErrors:Number(totals.auth_errors)};
   session.traffic.window=(await db.query("SELECT created_at AS at,http_status AS status,latency_ms AS \"latencyMs\",outcome FROM lazada_requests WHERE created_at>now()-interval '5 minutes' ORDER BY id DESC LIMIT 1000")).rows;
   session.traffic.restoreStarts(session.traffic.window);
   session.traffic.onPolicy=async state=>db.transaction(async tx=>{
    if(state.blocked)await tx.query("INSERT INTO settings(key,value) VALUES('lazada_blocked',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[state.blocked]);
    else await tx.query("DELETE FROM settings WHERE key='lazada_blocked'");
    await tx.query("INSERT INTO settings(key,value) VALUES('lazada_cooldown_until',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[String(state.cooldownUntil)]);
    await tx.query("INSERT INTO settings(key,value) VALUES('lazada_circuit',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()",[JSON.stringify({circuit:state.circuit,probeAt:state.probeAt,probeAttempts:state.probeAttempts,verifyRequired:state.verifyRequired})]);
    if(state.blocked)adapter.cache.clear();
   });
   session.traffic.onEvent=async e=>{
    await db.transaction(async tx=>{
     await tx.query('INSERT INTO lazada_requests(created_at,kind,item_id,sku_id,http_status,response_bytes,latency_ms,outcome) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[e.at,e.kind,e.itemId,e.skuId,e.status,e.bytes,e.latencyMs,e.outcome]);
     await tx.query('UPDATE lazada_metrics SET total=total+1,success=success+$1,challenges=challenges+$2,http429=http429+$3,http5xx=http5xx+$4,network_errors=network_errors+$5,auth_errors=auth_errors+$6,updated_at=now() WHERE id=1',[Number(['SUCCESS','REDIRECT'].includes(e.outcome)),Number(e.outcome==='BLOCKED'),Number(e.status===429),Number(e.status>=500),Number(e.outcome==='NETWORK_ERROR'),Number(e.outcome==='AUTH_ERROR')]);
    });
    if(e.sequence%100===0)await db.query('DELETE FROM lazada_requests WHERE id < (SELECT id FROM lazada_requests ORDER BY id DESC OFFSET 4999 LIMIT 1)');
   };
   await session.traffic.persist();
   const stored=await db.one("SELECT value FROM settings WHERE key='lazada_cookie'");if(stored)session.cookie=decryptCookie(stored.value,process.env.ENCRYPTION_KEY);await cookiePool.load();const telegram=await db.one("SELECT value FROM settings WHERE key='telegram_config'");if(telegram){const saved=JSON.parse(decryptCookie(telegram.value,process.env.ENCRYPTION_KEY));cfg.telegramToken=saved.token;cfg.chatId=saved.chatId;}await queue.recover();initialized=true;scheduler.run();alerts.run();menuTask=menu.run().catch(()=>console.error('Telegram menu stopped.'));}catch(e){console.error('Initialization failed:',e.code||e.name);await new Promise(r=>setTimeout(r,5000));}}};initialize();
 }
 const stop=async()=>{if(closing)return;closing=true;initialized=false;session.traffic.close();alerts.stop();await menu.stop();await menuTask;await adapter.close?.();await scheduler.stop();while(alerts.active)await new Promise(r=>setTimeout(r,100));await session.close();await db.close();server.close();};
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
 return {server,stop};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error('Startup failed:',e.name);process.exitCode=1;});
