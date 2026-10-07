import { AsyncLocalStorage } from 'node:async_hooks';
import { telegramBotKey } from './index.js';
import { createHash,randomBytes } from 'node:crypto';
import { AppError,lazadaUrl,productLink,productEditSchema,affiliateUrlSchema,sleep } from '../shared/index.js';
import { DurableQueue } from '../queue/index.js';
import { scanWindow } from '../shared/scan-window.js';
const html=v=>String(v??'').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const money=v=>v==null?'Chưa có giá':new Intl.NumberFormat('vi-VN').format(Number(v))+'đ';
const button=(text,data)=>({text,callback_data:data});
const home=[[button('➕ Thêm sản phẩm','add')],[button('📦 Quản lý sản phẩm','list:0')]];
const back=[[button('🏠 Menu chính','home')]];
const labels={add:'➕ Thêm sản phẩm',list:'📦 Quản lý sản phẩm',home:'🏠 Menu chính',cancel:'❌ Hủy thao tác'};
function replyKeyboard(flow=false){return {keyboard:[[ {text:labels.add} ],[{text:labels.list},{text:labels.home}],...(flow?[[{text:labels.cancel}]]:[])],resize_keyboard:true,is_persistent:true,one_time_keyboard:false,input_field_placeholder:flow?'Nhập thông tin hoặc bấm Hủy thao tác':'Chọn một nút bên dưới'};}
export class TelegramMenu {
 constructor(db,telegram,adapter=null){this.db=db;this.telegram=telegram;this.adapter=adapter;this.running=false;this.error=null;this.offset=0;this.key=null;this.chatContext=new AsyncLocalStorage();this.lastUpdateAt=null;this.keyboardModes=new Map();}
 chatId(){return this.chatContext.getStore()||this.telegram.cfg.chatId;}
 async subscribe(chatId){await this.db.query('INSERT INTO telegram_subscribers(bot_key,chat_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[telegramBotKey(this.telegram.cfg),String(chatId)]);}
 async resolveAllLookups(){if(scanWindow().active)return;const rows=(await this.db.query("SELECT s.chat_id FROM telegram_sessions s JOIN telegram_subscribers u ON u.chat_id=s.chat_id AND u.bot_key=$2 AND u.active WHERE s.bot_key=$1 AND s.data->>'step'='lookup' ORDER BY s.updated_at LIMIT 20",[this.key,telegramBotKey(this.telegram.cfg)])).rows;for(const r of rows){try{await this.chatContext.run(r.chat_id,()=>this.resolveLookup());}catch(e){if(e.permanent)await this.db.query('UPDATE telegram_subscribers SET active=false WHERE bot_key=$1 AND chat_id=$2',[telegramBotKey(this.telegram.cfg),r.chat_id]);else throw e;}}}
 async state(){const row=await this.db.one('SELECT data FROM telegram_sessions WHERE chat_id=$1 AND bot_key=$2',[String(this.chatId()),this.key]);return row?.data||null;}
 async save(s){await this.db.query('INSERT INTO telegram_sessions(chat_id,bot_key,data) VALUES($1,$2,$3::jsonb) ON CONFLICT(chat_id) DO UPDATE SET bot_key=EXCLUDED.bot_key,data=EXCLUDED.data,updated_at=now()',[String(this.chatId()),this.key,JSON.stringify(s)]);}
 async clear(){await this.db.query('DELETE FROM telegram_sessions WHERE chat_id=$1 AND bot_key=$2',[String(this.chatId()),this.key]);}
 keyboardMode(flow){const id=String(this.chatId());if(!this.keyboardModes.has(id)&&this.keyboardModes.size>=1000)this.keyboardModes.delete(this.keyboardModes.keys().next().value);this.keyboardModes.set(id,flow?'flow':'home');}
 async ensureKeyboard(flow){if(this.keyboardModes.get(String(this.chatId()))===(flow?'flow':'home'))return;await this.telegram.call('sendMessage',{chat_id:this.chatId(),text:flow?'✍️ Bạn có thể bấm Hủy thao tác hoặc Menu chính bên dưới.':'📋 Chọn thao tác bằng bảng nút dưới ô nhắn tin.',reply_markup:replyKeyboard(flow)});this.keyboardMode(flow);}
 async send(text,keyboard=back,s=null){
  const flow=Boolean(s);const useReply=keyboard===back||keyboard===null;
  if(!useReply)await this.ensureKeyboard(flow);
  const m=await this.telegram.call('sendMessage',{chat_id:this.chatId(),text,parse_mode:'HTML',reply_markup:useReply?replyKeyboard(flow):{inline_keyboard:keyboard},link_preview_options:{is_disabled:true}});
  if(useReply)this.keyboardMode(flow);
  if(s){s.messages=[...(s.messages||[]),m.message_id].slice(-90);await this.save(s);}return m;
 }
 async sendProduct(p,text,keyboard=back,s=null){
  const url=p.affiliate_url||p.fetch_url||p.normalized_url;
  if(url)text+='\n\n🛒 <a href="'+html(url).replace(/"/g,'&quot;')+'">Xem sản phẩm</a>';
  if(!p.image_url)return this.send(text,keyboard,s);
  const fitsCaption=text.length<=1024;
  const flow=Boolean(s),useReply=keyboard===back||keyboard===null;
  if(!useReply)await this.ensureKeyboard(flow);
  let m;
  try{m=await this.telegram.call('sendPhoto',{chat_id:this.chatId(),photo:p.image_url,...(fitsCaption?{caption:text,parse_mode:'HTML',reply_markup:useReply?replyKeyboard(flow):{inline_keyboard:keyboard}}:{})});}
  catch(error){
   if(!error.permanent||!/failed to get|wrong (?:file|type|remote)|invalid.*(?:photo|file|url)|photo.*invalid|image_process_failed|webpage_(?:curl_failed|media_empty)/i.test(error.message))throw error;
   return this.send(text,keyboard,s);
  }
  if(useReply&&fitsCaption)this.keyboardMode(flow);
  if(s){s.messages=[...(s.messages||[]),m.message_id].slice(-90);await this.save(s);}
  if(!fitsCaption)return this.send(text,keyboard,s);
  return m;
 }
 async cleanup(s){if(!s?.messages?.length)return;try{await this.telegram.call('deleteMessages',{chat_id:this.chatId(),message_ids:[...new Set(s.messages)].slice(-100)});}catch{this.error='Đã lưu sản phẩm, nhưng Telegram chưa cho dọn hết tin nhắn nhập liệu.';}}
 async cancel(){const s=await this.state();if(s?.draftId)await this.db.transaction(async tx=>{await tx.query("DELETE FROM jobs WHERE kind='SCAN' AND ref_id=$1 AND EXISTS(SELECT 1 FROM products WHERE id=$1 AND telegram_draft)",[s.draftId]);await tx.query('DELETE FROM products WHERE id=$1 AND telegram_draft',[s.draftId]);});await this.clear();await this.cleanup(s);}
 async menu(){await this.send('🎯 <b>LAZADA PRICE HUNTER</b>\n━━━━━━━━━━━━━━━━━━━━\nDanh sách chung: mọi người có thể thêm/sửa sản phẩm và cùng nhận cảnh báo. /stop để ngừng nhận tin.\n\nBấm nút lớn dưới ô nhắn tin để thêm hoặc quản lý sản phẩm 👇',null);}
 async list(page=0){
  page=Math.max(0,Math.min(Number(page)||0,100000));const rows=(await this.db.query('SELECT id,name FROM products WHERE NOT telegram_draft ORDER BY created_at DESC,id DESC LIMIT 9 OFFSET $1',[page*8])).rows;
  const kb=rows.slice(0,8).map(p=>[button('📦 '+String(p.name).slice(0,55),'view:'+p.id)]);
  const nav=[];if(page)nav.push(button('⬅️ Trước','list:'+(page-1)));if(rows.length>8)nav.push(button('Tiếp ➡️','list:'+(page+1)));if(nav.length)kb.push(nav);kb.push(...back);
  await this.send('📦 <b>QUẢN LÝ SẢN PHẨM</b>\n\n'+(rows.length?'Chọn sản phẩm để xem và sửa:':'Chưa có sản phẩm. Về menu chính để thêm.'),kb);
 }
 async product(id){if(!/^\d+$/.test(String(id)))throw new AppError('INVALID_ID','Sản phẩm không hợp lệ.');const p=await this.db.one('SELECT * FROM products WHERE id=$1 AND NOT telegram_draft',[id]);if(!p)throw new AppError('NOT_FOUND','Sản phẩm đã bị xóa.');return p;}
 card(p,title='THÔNG TIN SẢN PHẨM'){
  return `✅ <b>${title}</b>\n━━━━━━━━━━━━━━━━━━━━\n📦 <b>${html(p.name)}</b>\n\n💰 Giá hiện tại: <b>${money(p.lowest_price)}</b>\n${p.last_status==='OUT_OF_STOCK'?'🚫 Các phân loại đã hết hàng\n':p.last_status==='STOCK_UNCONFIRMED'?'⚠️ Chưa xác nhận có phân loại mua được\n':''}🎨 ${html(p.lowest_variation||'Chưa có phân loại')}\n${p.top3?.[0]?.priceKind==='coupon'?'🏷 Giá có ưu đãi theo phiên Lazada\n':''}\n📉 Giá đáy: <b>${p.min_price==null?'Không giới hạn':money(p.min_price)}</b>\n🎯 Giá mua được: <b>${p.max_price==null?'Không giới hạn':money(p.max_price)}</b>\n⏱ Chu kỳ quét: <b>${p.scan_interval===60?'1 phút':p.scan_interval+' giây'}</b>\n📍 Trạng thái: ${p.status==='PAUSED'?'Tạm dừng':p.status==='BLOCKED'?'Cần cập nhật cookie':'Đang theo dõi'}\n${p.error_message?'⚠️ '+html(p.error_message)+'\n':''}━━━━━━━━━━━━━━━━━━━━\nĐã đồng bộ với dashboard web.`;
 }
 edits(p){return [[button('📉 Sửa giá đáy','edit:'+p.id+':min'),button('🎯 Sửa giá mua được','edit:'+p.id+':max')],[button('⏱ Sửa thời gian quét','edit:'+p.id+':time'),button('🔗 Sửa link affiliate','edit:'+p.id+':aff')],[{text:'🛒 Mở sản phẩm',url:p.affiliate_url||p.fetch_url||p.normalized_url}],[button('⬅️ Danh sách','list:0'),button('🏠 Menu chính','home')]];}
 async show(id,title){const p=await this.product(id);await this.sendProduct(p,this.card(p,title),this.edits(p));}
 times(s){return [[10,20,30,60].map(n=>button(n===60?'1 phút':n+'s','time:'+s.rev+':'+n)),...back];}
 async start(){await this.cancel();const s={step:'link',rev:randomBytes(4).toString('hex'),messages:[],startedAt:Date.now()};await this.send('➕ <b>THÊM SẢN PHẨM · 1/4</b>\n\nGửi link sản phẩm Lazada. Bot sẽ hiện ảnh, tên và giá sau khi web lấy được dữ liệu.',back,s);return s;}
 async lookup(text,s){
  const url=this.adapter?await this.adapter.resolveProduct(text):lazadaUrl(text.trim());const existing=await this.db.one('SELECT * FROM products WHERE lazada_product_id=$1',[url.id]);
  if(existing?.telegram_draft)throw new AppError('DRAFT_EXISTS','Sản phẩm này đang được nhập. Về menu chính rồi thử lại.');
  if(existing){if(!existing.last_scan_at)throw new AppError('NOT_READY','Sản phẩm này đã có trên web nhưng chưa quét thành công. Kiểm tra cookie rồi thử lại.');s.productId=existing.id;s.step='min';await this.sendProduct(existing,'📦 <b>'+html(existing.name)+'</b>\n💰 Giá gần nhất: '+money(existing.lowest_price)+'\n🎨 '+html(existing.lowest_variation||'')+'\n\n<b>Bước 2/4 · Giá đáy</b>\nNhập số tiền, ví dụ <code>300000</code>. Nhập <code>0</code> nếu không cần giới hạn dưới.',back,s);return;}
  const p=await this.db.one("INSERT INTO products(lazada_product_id,normalized_url,fetch_url,source,telegram_draft) VALUES($1,$2,$3,'TELEGRAM',true) ON CONFLICT DO NOTHING RETURNING id",[url.id,url.url,url.fetchUrl]);if(!p)throw new AppError('DUPLICATE','Sản phẩm vừa được thêm ở nơi khác. Gửi lại link.');
  s.draftId=p.id;s.productId=p.id;s.step='lookup';await this.save(s);await new DurableQueue(this.db).enqueue('SCAN',p.id,1);
  await this.send('🔎 Web đang quét tên, phân loại và giá sản phẩm…\nBot sẽ báo lại sau khi có kết quả.',back,s);
 }
 async resolveLookup(){const s=await this.state();if(s?.step!=='lookup')return;const p=await this.db.one('SELECT * FROM products WHERE id=$1',[s.productId]);
  if(!p){await this.clear();return;}
  if(p.error_code){s.step='lookupRetry';await this.send('⚠️ Chưa lấy được giá: '+html(p.error_message||p.error_code)+'\nCập nhật cookie trên web nếu cần, rồi bấm Thử lại.',[[button('🔄 Thử lại','retry:'+s.rev)],...back],s);return;}
  if(!p.last_scan_at){const blocked=await this.db.one("SELECT value FROM settings WHERE key='lazada_blocked'");if(blocked){s.step='lookupRetry';await this.send('⚠️ Web đang dừng quét vì Lazada cần đăng nhập hoặc xác minh. Cập nhật cookie trên web, rồi bấm Thử lại.',[[button('🔄 Thử lại','retry:'+s.rev)],...back],s);}else await new DurableQueue(this.db).enqueue('SCAN',p.id,1);return;}
  s.step='min';await this.sendProduct(p,'📦 <b>'+html(p.name)+'</b>\n💰 Giá hiện tại: <b>'+money(p.lowest_price)+'</b>\n🎨 '+html(p.lowest_variation||'')+'\n\n<b>Bước 2/4 · Giá đáy</b>\nNhập số tiền, ví dụ <code>300000</code>. Nhập <code>0</code> nếu không cần giới hạn dưới.',back,s);
 }
 amount(text){const raw=text.trim().replace(/[. ,₫đ]/g,'');if(!/^\d{1,15}$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw new AppError('INVALID_PRICE','Nhập số tiền không âm, ví dụ 300000 hoặc 300.000.');return Number(raw);}
 async finish(s,seconds){
  const values=productEditSchema.parse({min_price:s.min,max_price:s.max,scan_interval:seconds});
  await this.db.transaction(async tx=>{const p=await tx.one('SELECT id FROM products WHERE id=$1 FOR UPDATE',[s.productId]);if(!p)throw new AppError('NOT_FOUND','Sản phẩm đã bị xóa.');await tx.query("UPDATE products SET min_price=$2,max_price=$3,scan_interval=$4,telegram_draft=false,status='ACTIVE',next_scan_at=now(),updated_at=now() WHERE id=$1",[s.productId,values.min_price,values.max_price,seconds]);await new DurableQueue(tx).enqueue('SCAN',s.productId,1);});
  await this.show(s.productId,'ĐÃ LƯU SẢN PHẨM');await this.clear();await this.cleanup(s);
 }
 async callback(q){
  await this.telegram.call('answerCallbackQuery',{callback_query_id:q.id});const data=String(q.data||'');const s=await this.state();
  if(data==='home'){await this.cancel();await this.menu();return;}
  if(data==='add'){await this.start();return;}
  if(data.startsWith('list:')){await this.cancel();await this.list(data.split(':')[1]);return;}
  if(data.startsWith('view:')){await this.cancel();await this.show(data.split(':')[1]);return;}
  if(data.startsWith('edit:')){const [,id,field]=data.split(':');if(!['min','max','time','aff'].includes(field))return;const p=await this.product(id);await this.cancel();const next={step:'edit',field,productId:p.id,rev:randomBytes(4).toString('hex'),messages:[],startedAt:Date.now()};await this.send('✏️ <b>'+html(p.name)+'</b>\n\n'+(field==='time'?'Chọn thời gian quét mới:':field==='aff'?'Dán link affiliate HTTPS. Nhập 0 để bỏ link affiliate.':'Nhập '+(field==='min'?'giá đáy':'giá mua được')+' mới bằng số tiền VNĐ:'),field==='time'?this.times(next):back,next);return;}
  const [action,rev,value]=data.split(':');if(!s||rev!==s.rev){await this.send('Nút này thuộc bước nhập cũ. Chọn lại thao tác từ menu chính.',home);return;}
  if(q.message?.message_id&&!s.messages.includes(q.message.message_id))s.messages.push(q.message.message_id);
  if(action==='retry'&&s.step==='lookupRetry'){if((await this.db.one("SELECT value FROM settings WHERE key='lazada_blocked'"))?.value){await this.send('Cần cập nhật cookie và tiếp tục quét trên web trước.',back,s);return;}await this.db.query("UPDATE products SET status='ACTIVE',error_code=NULL,error_message=NULL WHERE id=$1 AND telegram_draft",[s.productId]);s.step='lookup';await this.save(s);await new DurableQueue(this.db).enqueue('SCAN',s.productId,1);return;}
  if(action==='time'&&[10,20,30,60].includes(Number(value))){if(s.step==='time')await this.finish(s,Number(value));else if(s.step==='edit'&&s.field==='time')await this.editValue(s,Number(value));}
 }
 async editValue(s,value){await this.db.transaction(async tx=>{const p=await tx.one('SELECT * FROM products WHERE id=$1 AND NOT telegram_draft FOR UPDATE',[s.productId]);if(!p)throw new AppError('NOT_FOUND','Sản phẩm đã bị xóa.');const values=productEditSchema.parse({min_price:s.field==='min'?value:p.min_price==null?null:Number(p.min_price),max_price:s.field==='max'?value:p.max_price==null?null:Number(p.max_price),scan_interval:s.field==='time'?value:p.scan_interval});
  const aff=s.field==='aff'?affiliateUrlSchema.parse(value==='0'?null:value):p.affiliate_url;
  await tx.query("UPDATE products SET min_price=$2,max_price=$3,scan_interval=$4,affiliate_url=$5,next_scan_at=now()+($4::int*interval '1 second'),updated_at=now() WHERE id=$1 AND NOT telegram_draft",[p.id,values.min_price,values.max_price,values.scan_interval,aff??null]);});await this.show(s.productId,'ĐÃ CẬP NHẬT');await this.clear();await this.cleanup(s);
 }
 async message(m){const text=String(m.text||'').trim();
  if(text===labels.add){await this.start();return;}
  if(text===labels.list){await this.cancel();await this.list();return;}
  if(text===labels.home||text===labels.cancel){await this.cancel();await this.menu();return;}
  if(/^\/stop(?:@\w+)?$/.test(text)){await this.db.query('UPDATE telegram_subscribers SET active=false WHERE bot_key=$1 AND chat_id=$2',[telegramBotKey(this.telegram.cfg),String(this.chatId())]);await this.cancel();await this.send('🔕 Đã ngừng nhận cảnh báo. Gửi /start để bật lại.');return;}if(/^\/start(?:@\w+)?(?:\s.*)?$/.test(text))await this.db.query('UPDATE telegram_subscribers SET active=true WHERE bot_key=$1 AND chat_id=$2',[telegramBotKey(this.telegram.cfg),String(this.chatId())]);if(/^\/(start|menu|cancel)(?:@\w+)?(?:\s.*)?$/.test(text)){await this.cancel();await this.menu();return;}if(/^\/add(?:@\w+)?$/.test(text)){await this.start();return;}if(/^\/products(?:@\w+)?$/.test(text)){await this.cancel();await this.list();return;}
  let s=await this.state();if(!s){let link=false;try{productLink(text);link=true;}catch{}if(!link){await this.menu();return;}s=await this.start();}s.messages=[...(s.messages||[]),m.message_id].slice(-90);await this.save(s);
  try{if(s.step==='link')await this.lookup(text,s);else if(s.step==='min'){s.min=this.amount(text);s.step='max';await this.send('<b>Bước 3/4 · Giá mua được</b>\n\nNhập giá cao nhất bạn chấp nhận mua, ví dụ <code>600000</code>. Giá này phải lớn hơn hoặc bằng giá đáy '+money(s.min)+'.',back,s);}else if(s.step==='max'){s.max=this.amount(text);if(s.max<s.min)throw new AppError('INVALID_BOUNDS','Giá mua được phải lớn hơn hoặc bằng giá đáy. Nhập lại giá mua được.');s.step='time';await this.send('<b>Bước 4/4 · Thời gian quét</b>\n\nChọn chu kỳ quét (gồm thời gian quét và nghỉ):',this.times(s),s);}else if(s.step==='edit'&&s.field!=='time')await this.editValue(s,s.field==='aff'?text:this.amount(text));else await this.send(s.step==='lookup'?'Web đang lấy giá, bạn chờ một chút nhé.':'Bấm nút bên dưới để tiếp tục hoặc về menu chính.',s.step==='time'?this.times(s):back,s);
  }catch(e){await this.send('⚠️ '+html(e.name==='ZodError'?(s.field==='aff'?'Link affiliate không hợp lệ. Dán link https:// hoặc nhập 0 để bỏ.':'Giá đáy không được vượt giá mua được. Hãy nhập lại.'):e.code?e.message:'Chưa xử lý được. Thử lại hoặc về menu chính.'),back,s);}
 }
 async initialize(){
  const cfg=this.telegram.cfg;this.key=createHash('sha256').update(cfg.telegramToken+':'+cfg.chatId).digest('hex').slice(0,20);
  const cursor=await this.db.one('SELECT value FROM settings WHERE key=$1',['telegram_cursor_'+this.key]);this.offset=cursor?Number(cursor.value):0;
  const webhook=await this.telegram.call('getWebhookInfo');if(webhook.url)throw new AppError('WEBHOOK_CONFLICT','Bot đang kết nối với ứng dụng khác. Menu chưa hoạt động.');
  const chat=await this.telegram.call('getChat',{chat_id:cfg.chatId});if(chat.type!=='private')throw new AppError('PRIVATE_REQUIRED','Menu quản lý cần kết nối cuộc trò chuyện riêng của bạn với bot.');
  if(!cursor){const old=await this.telegram.call('getUpdates',{offset:-1,limit:1,timeout:0,allowed_updates:['message','callback_query']});this.offset=old.length?old[0].update_id+1:0;await this.storeOffset();}
  await this.subscribe(cfg.chatId);
  const commands=[{command:'menu',description:'Menu danh sách chung'},{command:'add',description:'Thêm sản phẩm chung'},{command:'products',description:'Quản lý sản phẩm chung'},{command:'cancel',description:'Hủy nhập và về menu'},{command:'stop',description:'Ngừng nhận cảnh báo'}];
  await this.telegram.call('setMyCommands',{scope:{type:'all_private_chats'},commands});
  await this.telegram.call('setMyCommands',{scope:{type:'chat',chat_id:cfg.chatId},commands});
  await this.telegram.call('setChatMenuButton',{menu_button:{type:'commands'}});
  await this.telegram.call('setChatMenuButton',{chat_id:cfg.chatId,menu_button:{type:'commands'}});
  const installed=await this.db.one('SELECT value FROM settings WHERE key=$1',['telegram_menu_'+this.key]);
  const keyboardInstalled=await this.db.one('SELECT value FROM settings WHERE key=$1',['telegram_reply_keyboard_v1_'+this.key]);
  if(!installed||!keyboardInstalled){const state=await this.state();if(state)await this.ensureKeyboard(true);else await this.menu();await this.db.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO NOTHING',['telegram_menu_'+this.key,'ready']);await this.db.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO NOTHING',['telegram_reply_keyboard_v1_'+this.key,'ready']);}
 }
 async storeOffset(){await this.db.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()',['telegram_cursor_'+this.key,String(this.offset)]);}
 async run(){this.running=true;while(this.running){const cfg=this.telegram.cfg;if(!cfg.telegramToken||!cfg.chatId){await sleep(1000);continue;}const expected=createHash('sha256').update(cfg.telegramToken+':'+cfg.chatId).digest('hex').slice(0,20);
  try{if(this.key!==expected)await this.initialize();await this.resolveAllLookups();const updates=await this.telegram.call('getUpdates',{offset:this.offset,limit:20,timeout:5,allowed_updates:['message','callback_query']});for(const u of updates){if(!this.running)break;const m=u.message||u.callback_query?.message,actor=u.message?.from||u.callback_query?.from;
    if(m?.chat?.type==='private'&&String(actor?.id)===String(m.chat.id)&&!actor?.is_bot){await this.chatContext.run(String(m.chat.id),async()=>{await this.subscribe(m.chat.id);try{if(u.callback_query)await this.callback(u.callback_query);else await this.message(u.message);}catch(e){if(e.code==='NIGHT_PAUSED')await this.send('?? '+html(e.message));else if(e.name==='ZodError'||['NOT_FOUND','INVALID_ID'].includes(e.code))await this.send('⚠️ '+html(e.name==='ZodError'?'Giá đáy không được vượt giá mua được. Nhập lại hoặc về menu chính.':e.message));else if(e.permanent)await this.db.query('UPDATE telegram_subscribers SET active=false WHERE bot_key=$1 AND chat_id=$2',[telegramBotKey(this.telegram.cfg),String(m.chat.id)]);else throw e;}});this.lastUpdateAt=new Date().toISOString();}
    this.offset=u.update_id+1;await this.storeOffset();}
   this.error=null;
  }catch(e){this.error=e.code==='WEBHOOK_CONFLICT'||e.code==='PRIVATE_REQUIRED'?e.message:'Menu Telegram tạm mất kết nối, đang thử lại.';this.key=null;await sleep(Math.max(3000,Math.min(e.retryMs||5000,30000)));}
  await sleep(100);
 }}
 async stop(){this.running=false;}
 status(){return {active:Boolean(this.key&&!this.error),error:this.error,lastUpdateAt:this.lastUpdateAt};}
}
