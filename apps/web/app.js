const $=s=>document.querySelector(s), money=n=>n==null?'—':new Intl.NumberFormat('vi-VN').format(Number(n))+'đ';
let page=1,products=[],polling=false,pollTimer,lookupTimer,lookupVersion=0,lastStatus=null,serverOffset=0,cookiesLoaded=false,cookieEditId=null;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path,method='GET',body){const res=await fetch('/api'+path,{method,headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const data=await res.json();if(res.status===401){if(!$('#login').open)$('#login').showModal();throw new Error(data.error);}if(!res.ok)throw new Error(data.error||'Không thể kết nối.');return data;}
function notice(text){$('#notice').textContent=text;$('#notice').classList.toggle('hidden',!text);}
function bounds(form){const v=Object.fromEntries(new FormData(form));return {...v,min_price:v.min_price===''?null:Number(v.min_price),max_price:v.max_price===''?null:Number(v.max_price),scan_interval:Number(v.scan_interval)};}
function bindForm(id,handler){$(id).addEventListener('submit',async e=>{e.preventDefault();const form=e.target,button=form.querySelector('button[type=submit],button:last-child');button.disabled=true;form.querySelector('.form-error').textContent='';try{await handler(form);}catch(err){form.querySelector('.form-error').textContent=err.message;}finally{button.disabled=false;}});}
bindForm('#login-form',async f=>{await api('/login','POST',{token:f.token.value});f.reset();$('#login').close();await refresh();});
bindForm('#product-form',async f=>{await api('/products','POST',bounds(f));$('#product-modal').close();f.reset();notice('Đã thêm sản phẩm vào hàng đợi quét.');await refresh();});
bindForm('#edit-form',async f=>{const p=bounds(f);await api('/products/'+p.id,'PATCH',p);$('#edit-modal').close();await refresh();});
bindForm('#store-form',async f=>{await api('/stores/resolve','POST',{url:f.url.value});await api('/stores','POST',bounds(f));$('#store-modal').close();f.reset();$('#save-store').disabled=true;notice('Đã lưu cửa hàng. Sản phẩm sẽ xuất hiện ngay khi được tìm thấy.');await refresh();});
bindForm('#cookie-form',async f=>{await api('/cookie','POST',{cookie:f.cookie.value});f.reset();$('#cookie-modal').close();notice('Đã lưu phiên Lazada và tiếp tục quét.');await refresh();});
async function refreshCookies(){
 const data=await api('/cookies');const names={READY:'Đã lưu · chưa kiểm tra',OK:'Đã lấy giá thành công',VERIFY_REQUIRED:'Lazada yêu cầu xác minh',EXPIRED:'Lazada báo phiên không hợp lệ'};
 for(const c of data.cookies){c.displayState=!c.enabled?'Đã tắt':['VERIFY_REQUIRED','EXPIRED'].includes(c.state)&&!c.verification_confirmed?'Tạm dừng · chưa xác nhận lỗi riêng':data.blocked&&['READY','OK'].includes(c.state)?'Đang chờ · hệ thống tạm dừng':names[c.state]||c.state;}
 $('#cookie-summary').textContent=data.cookies.length+'/5 phiên · '+data.cookies.filter(c=>c.enabled).length+' đang bật';
 $('#cookie-list').innerHTML=data.cookies.length?data.cookies.map((c,i)=>'<article class="cookie-row"><span class="cookie-avatar" aria-hidden="true">'+(i+1)+'</span><div class="cookie-info"><strong>'+esc(c.label)+'</strong><div class="cookie-meta"><span class="cookie-state" data-state="'+esc(c.enabled?c.state:'OFF')+'">'+esc(c.displayState)+'</span>'+(c.last_success_at?'<span class="muted">Lấy giá lúc '+esc(localTime(c.last_success_at))+'</span>':'')+'</div></div><div class="actions"><button class="outline" data-cookie-edit="'+esc(c.id)+'" data-cookie-label="'+esc(c.label)+'">Cập nhật</button><button class="ghost" data-cookie-id="'+esc(c.id)+'" data-enabled="'+(!c.enabled)+'">'+(c.enabled?'Tắt':'Bật')+'</button></div></article>').join(''):'<p class="cookie-empty">Chưa có phiên nào. Bấm Thêm cookie để bắt đầu.</p>';
}
bindForm('#cookie-add-form',async f=>{await api(cookieEditId?'/cookies/'+cookieEditId:'/cookies',cookieEditId?'PATCH':'POST',{label:f.label.value,cookie:f.cookie.value});f.reset();$('#cookie-add-modal').close();notice(cookieEditId?'Đã cập nhật phiên và tiếp tục quét.':'Đã thêm cookie. Chỉ luân phiên các phiên hợp lệ; không thay đổi thời gian quét.');await refreshCookies();});
$('#cookie-add').onclick=()=>{cookieEditId=null;$('#cookie-add-form').reset();$('#cookie-add-form h2').textContent='Thêm cookie Lazada';$('#cookie-add-form button[type=submit]').textContent='Thêm cookie';$('#cookie-add-modal').showModal();};
$('#cookie-list').onclick=async e=>{const edit=e.target.closest('button[data-cookie-edit]');if(edit){cookieEditId=edit.dataset.cookieEdit;$('#cookie-add-form').reset();$('#cookie-add-form').label.value=edit.dataset.cookieLabel;$('#cookie-add-form h2').textContent='Cập nhật cookie';$('#cookie-add-form button[type=submit]').textContent='Lưu cookie mới';$('#cookie-add-modal').showModal();return;}const b=e.target.closest('button[data-cookie-id]');if(!b)return;b.disabled=true;try{await api('/cookies/'+b.dataset.cookieId,'PATCH',{enabled:b.dataset.enabled==='true'});await refreshCookies();}catch(error){notice(error.message);b.disabled=false;}};
setInterval(()=>{if(!document.hidden&&lastStatus)refreshCookies().catch(()=>{});},15000);
let telegramSettings=null;
let telegramDiscovering=false;
function showTelegramSettings(result){
 telegramSettings=result;$('#telegram-result').classList.toggle('hidden',!result.active);if(!result.active)return;
 $('#telegram-link').href=result.url;$('#telegram-link').textContent='@'+result.username;
 $('#telegram-help').textContent=result.saved?'Đã lưu kết nối. Bạn có thể gửi tin nhắn test.':'Đã nhận diện bot. Chọn nơi nhận rồi bấm Lưu.';
 $('#telegram-recipient').innerHTML='<option value="">Chọn nơi nhận…</option>'+result.chats.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.label)+' ('+esc(c.id)+')</option>').join('')+'<option value="manual">Nhập Chat ID</option>';
 $('#telegram-recipient').value=result.selectedChatId||'manual';$('#telegram-chat-id').value=result.selectedChatId||'';
 $('#telegram-manual').classList.toggle('hidden',$('#telegram-recipient').value!=='manual');
 $('#telegram-discover').classList.toggle('hidden',result.saved);$('#telegram-save').disabled=result.saved;$('#telegram-modal-test').disabled=!result.saved;
 $('#telegram-message').textContent=result.saved?'Kết nối đã lưu.':result.warning||(!result.chats.length?'Chưa thấy cuộc trò chuyện nhận tin. Nếu đã nhắn với bot, bấm Tìm nơi nhận; hoặc nhập Chat ID.':'');
}
bindForm('#telegram-form',async f=>{const result=await api('/telegram/connect','POST',{token:f.token.value});f.reset();showTelegramSettings(result);});
$('#telegram-open').onclick=async()=>{$('#telegram-modal').showModal();try{showTelegramSettings(await api('/telegram/settings'));}catch(e){$('#telegram-form .form-error').textContent=e.message;}};
$('#telegram-recipient').onchange=()=>{$('#telegram-manual').classList.toggle('hidden',$('#telegram-recipient').value!=='manual');if(telegramSettings?.saved){$('#telegram-save').disabled=true;$('#telegram-modal-test').disabled=true;$('#telegram-message').textContent='Bấm Kết nối để thay đổi nơi nhận.';}};
async function discoverTelegram(manual=false){if(telegramDiscovering)return;telegramDiscovering=true;const b=$('#telegram-discover');b.disabled=true;try{const result=await api('/telegram/discover','POST',{});if(manual||result.chats.length)showTelegramSettings(result);else if(telegramSettings)telegramSettings.revision=result.revision;}catch(e){if(manual)$('#telegram-message').textContent=e.message;}finally{telegramDiscovering=false;b.disabled=false;}}
$('#telegram-discover').onclick=()=>discoverTelegram(true);
setInterval(()=>{if(!document.hidden&&$('#telegram-modal').open&&telegramSettings?.active&&!telegramSettings.saved&&!telegramSettings.chats.length&&!$('#telegram-chat-id').value)discoverTelegram();},5000);
$('#telegram-save').onclick=async()=>{const b=$('#telegram-save');b.disabled=true;try{const chatId=$('#telegram-recipient').value==='manual'?$('#telegram-chat-id').value:$('#telegram-recipient').value;showTelegramSettings(await api('/telegram/save','POST',{revision:telegramSettings.revision,chatId}));notice('Đã lưu kết nối Telegram.');await refresh();}catch(e){$('#telegram-message').textContent=e.message;b.disabled=false;}};
async function sendTelegramTest(button,inModal=false){button.disabled=true;try{await api('/telegram/test','POST',{});const text='Đã gửi tin nhắn test kết nối thành công đến Telegram.';notice(text);if(inModal)$('#telegram-message').textContent=text;}catch(e){if(inModal)$('#telegram-message').textContent=e.message;else notice(e.message);}finally{button.disabled=false;}}
$('#telegram-modal-test').onclick=()=>sendTelegramTest($('#telegram-modal-test'),true);
$('#telegram-test').onclick=()=>sendTelegramTest($('#telegram-test'));
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>b.closest('dialog').close();
$('#add-product').onclick=()=>$('#product-modal').showModal();$('#add-store').onclick=()=>$('#store-modal').showModal();$('#cookie-open').onclick=()=>$('#cookie-modal').showModal();
$('#logout').onclick=async()=>{await api('/logout','POST',{});$('#login').showModal();};
$('#resume').onclick=async()=>{try{await api('/resume','POST',{});notice('Đã tiếp tục quét.');await refresh();}catch(e){notice(e.message);}};
$('#retry-alerts').onclick=async()=>{try{await api('/alerts/retry','POST',{});notice('Đã đưa cảnh báo lỗi vào hàng đợi gửi lại.');}catch(e){notice(e.message);}};
$('#previous').onclick=()=>{if(page>1){page--;refresh();}};$('#next').onclick=()=>{if(products.length===50){page++;refresh();}};
$('#store-form').url.addEventListener('input',e=>{
 clearTimeout(lookupTimer);const version=++lookupVersion;$('#save-store').disabled=true;$('#store-name').textContent='Đang kiểm tra cửa hàng…';
 lookupTimer=setTimeout(async()=>{try{const s=await api('/stores/resolve','POST',{url:e.target.value});if(version!==lookupVersion)return;$('#store-name').textContent='🟢 '+s.name;$('#save-store').disabled=false;}catch(err){if(version===lookupVersion)$('#store-name').textContent=err.message;}},500);
});
$('#products').addEventListener('click',async e=>{const b=e.target.closest('button[data-action]');if(!b)return;const p=products.find(p=>String(p.id)===b.dataset.id);try{
 if(b.dataset.action==='edit'){const f=$('#edit-form');f.elements.namedItem('id').value=p.id;f.min_price.value=p.min_price??'';f.max_price.value=p.max_price??'';f.scan_interval.value=p.scan_interval;f.affiliate_url.value=p.affiliate_url||'';$('#edit-modal').showModal();return;}
 if(b.dataset.action==='delete'){if(!confirm('Xóa sản phẩm khỏi danh sách theo dõi?'))return;await api('/products/'+p.id,'DELETE');}
 else await api('/products/'+p.id+'/'+b.dataset.action,'POST',{});
 notice(b.dataset.action==='scan'?'Đã ưu tiên sản phẩm trong hàng đợi.':'Đã cập nhật sản phẩm.');await refresh();
 }catch(err){notice(err.message);}});
function countdown(product){
 if(lastStatus?.scanWindow?.active)return 'Nghỉ săn giá ban đêm · tiếp tục lúc 06:30';
 if(lastStatus?.blocked||product.status==='BLOCKED')return 'Dừng quét · cần cập nhật cookie';
 if(product.status==='PAUSED')return 'Đã tạm dừng';
 if(lastStatus?.browser?.manualVerification){const own=lastStatus.browser.workers?.find(w=>String(w.productId)===String(product.id));return own?.waiting?'Chờ bạn xác minh thủ công trong Chrome':'Tạm dừng · chờ xác minh trong Chrome';}
 if(product.job_status==='RUNNING'){const elapsed=product.last_scan_started_at?Math.max(0,(Date.now()+serverOffset-new Date(product.last_scan_started_at).getTime())/1000):null;return elapsed==null?'Đang quét…':'Đang quét · '+elapsed.toFixed(1)+'s';}
 if(product.job_status==='PENDING')return 'Đang chờ worker';
 const seconds=Math.max(0,Math.ceil((new Date(product.next_scan_at).getTime()-(Date.now()+serverOffset))/1000));
 return seconds>0?(product.error_code?'Thử lại sau ':'Quét sau ')+seconds+'s':'Đến lượt quét…';
}
function tickCountdown(){
 showTraffic(lastStatus?.lazadaTraffic);
 for(const e of document.querySelectorAll('[data-countdown]')){const p=products.find(p=>String(p.id)===e.dataset.countdown);if(p)e.textContent=countdown(p);}
 if(lastStatus){const working=lastStatus.workers.filter(w=>w.state==='SCANNING').length;let text;
  if(lastStatus.blocked)text='Quét đang dừng vì Lazada cần xác minh.';
  else if(working)text='Có '+working+' worker đang quét. Các worker còn lại chờ công việc.';
  else if(Number(lastStatus.queue)>0)text='Worker đang chờ xử lý hàng đợi.';
  else if(lastStatus.health?.next_scan_at){const n=Math.max(0,Math.ceil((new Date(lastStatus.health.next_scan_at).getTime()-Date.now()-serverOffset)/1000));text=n?'Worker đang chờ · lượt quét tiếp theo sau '+n+'s':'Đang đến lượt quét tiếp theo…';}
  else text='Worker đang chờ · chưa có sản phẩm bật theo dõi.';
  $('#scan-wait').textContent=text;
 }
}
function localTime(value){return value?new Date(value).toLocaleTimeString('vi-VN'):'';}
let savedRequests=[];
function showTraffic(t){
 if(!t)return;const cooldown=t.cooldownUntil?Math.max(0,Math.ceil((t.cooldownUntil-Date.now()-serverOffset)/1000)):0;
 const probeSeconds=t.probeAt?Math.max(0,Math.ceil((t.probeAt-Date.now()-serverOffset)/1000)):0;
 $('#lazada-traffic').textContent=lastStatus?.scanWindow?.active?'Đã dừng yêu cầu Lazada · nghỉ đến 06:30':t.blocked?(t.circuitState==='HALF_OPEN'?'Đang thử một yêu cầu để kiểm tra kết nối':t.verifyRequired?'Đã dừng · cần đăng nhập / xác minh lại':`Đã tạm dừng · kiểm tra kết nối lại sau ${probeSeconds}s`):cooldown?'Lazada đang giới hạn truy cập · chờ '+cooldown+'s':`${t.requestsLastMinute}/${t.maxRequestsPerMinute??"—"} yêu cầu trong 60 giây gần nhất · tối thiểu ${t.gapMs/1000}s giữa các yêu cầu · ${t.waiting} đang chờ · ${t.active} đang gửi`;
 if(t.loggingError)$('#lazada-traffic').textContent+=' · chưa lưu được lịch sử';
 const m=t.metrics||{},c=lastStatus?.productCache||{},q=lastStatus?.queueMetrics||{};
 $('#night-mode').textContent=lastStatus?.scanWindow?.active?'🌙 Đang nghỉ săn giá từ 00:30–06:30. Không quét hoặc gửi tin nhắc giá. Sau 06:30 tự trở lại chu kỳ đã đặt.':'☀️ Chu kỳ đã đặt là lịch mục tiêu; khi nhiều sản phẩm cùng đến lượt, giới hạn yêu cầu chung có thể làm quét muộn hơn. Từ 00:30–06:30 nghỉ săn giá (giờ Việt Nam).';
 $('#system-state').textContent=({HEALTHY:'Bình thường',DEGRADED:'Đang giảm tải',CHALLENGED:'Tạm dừng',VERIFY_REQUIRED:'Cần xác minh'})[lastStatus?.healthState]||'Đang kiểm tra';
 $('#circuit-state').textContent=({CLOSED:'Được phép lấy giá',OPEN:'Tạm ngắt yêu cầu',HALF_OPEN:'Thử lại một yêu cầu'})[t.circuitState]||'—';
 $('#request-totals').textContent=(m.total??0)+' / '+(m.success??0);
 $('#request-errors').textContent=`Xác minh: ${m.challenges??0} · Giới hạn: ${m.http429??0} · Lỗi máy chủ: ${m.http5xx??0} · Lỗi mạng: ${m.networkErrors??0} · Hết phiên: ${m.authErrors??0}`;
 $('#request-latency').textContent=((m.avgLatencyMs||0)/1000).toFixed(2)+'s / '+((m.p95LatencyMs||0)/1000).toFixed(2)+'s';
 $('#request-rates').textContent=`Trung bình / mức 95% · Lỗi ${((m.errorRate||0)*100).toFixed(1)}% · Xác minh ${((m.challengeRate||0)*100).toFixed(1)}% · 5 phút gần nhất`;
 $('#cache-rate').textContent=((c.hitRate||0)*100).toFixed(1)+'%';
 $('#cache-detail').textContent=`Đã dùng: ${c.hits??0} · Cần lấy mới: ${c.misses??0} · Lưu ${c.entries??0} sản phẩm, ${Math.round((c.bytes||0)/1024)} KB · Hiệu lực ${(c.ttlMs||0)/1000}s · Từ lần mở ứng dụng này`;
 $('#queue-health').textContent=`Hàng đợi: ${q.pending??0} chờ, ${q.running??0} đang làm · Lượt chờ lâu nhất ${Math.floor(Number(q.oldest_age_seconds)||0)}s · Đường lấy dữ liệu bận ${((m.utilization||0)*100).toFixed(1)}% trong 5 phút`;
 $('#governor-health').textContent=`${lastStatus?.scanEngine?.startsWith('browser')?'Chrome · '+(lastStatus?.browser?.manualVerification?'Chờ bạn xác minh trong Chrome':'Lấy giá bằng trình duyệt')+' · ':''}Tài nguyên Node: ${lastStatus?.memoryMb??0} MB RAM · Độ trễ xử lý ${lastStatus?.lagMs??0}ms · ${lastStatus?.concurrency??0} worker · ${({NORMAL:'Bình thường',HIGH_LOAD:'Giảm tải, nghỉ tìm cửa hàng',CRITICAL:'Tải cao, giữ một worker'})[lastStatus?.resourceState]||'Đang kiểm tra'}`;
 const records=t.recent?.length?t.recent:savedRequests;
 if($('#request-details').open)$('#request-history').innerHTML=records.length?records.map(r=>`<tr><td>${esc(localTime(r.at||r.created_at))}</td><td>${esc(({PRODUCT:'Trang sản phẩm',PRICE:'Bảng giá',STORE:'Cửa hàng',LINK:'Mở link chia sẻ'}[r.kind])||r.kind)}${r.itemId||r.item_id?' #'+esc(r.itemId||r.item_id):''}</td><td>${esc(r.status??r.http_status??'Mất kết nối')} · ${Math.round((r.bytes??r.response_bytes??0)/1024)} KB</td><td>${((r.latencyMs??r.latency_ms??0)/1000).toFixed(2)}s</td><td>${esc(({SUCCESS:'Đã nhận dữ liệu',BLOCKED:'Cần xác minh',AUTH_ERROR:'Phiên hết hạn',TRANSIENT:'Tăng thời gian chờ',TOKEN_REFRESH:'Làm mới phiên',REDIRECT:'Chuyển tới sản phẩm',NETWORK_ERROR:'Lỗi kết nối'}[r.outcome])||r.outcome)}</td></tr>`).join(''):'<tr><td colspan="5">Chưa có yêu cầu nào từ khi bật ghi nhận.</td></tr>';
}
$('#request-details').addEventListener('toggle',async()=>{if(!$('#request-details').open)return;try{savedRequests=await api('/lazada/requests');showTraffic(lastStatus?.lazadaTraffic);}catch{$('#request-history').innerHTML='<tr><td colspan="5">Chưa tải được lịch sử truy cập.</td></tr>';}});
function showConnections(s){
 const h=s.health||{},t=s.telegramHealth||{};$('#telegram-menu-health').textContent=s.telegramMenu?.error?'Menu Telegram: '+s.telegramMenu.error:s.telegramMenu?.active?'Menu Telegram: đang hoạt động · thêm và sửa sản phẩm trên bot':'Menu Telegram: đang khởi động';
 $('#app-health').textContent=s.error?'Ứng dụng: '+s.error:'Ứng dụng: '+({HEALTHY:'hoạt động bình thường',DEGRADED:'đang giảm tải / kiểm tra lỗi',CHALLENGED:'tạm dừng lấy giá',VERIFY_REQUIRED:'cần xác minh phiên Lazada'}[s.healthState]||'đang kết nối');
 $('#cookie-health').textContent=!s.cookieConfigured?'Cookie Lazada: chưa kết nối':s.blocked==='BLOCKED'?'Cookie Lazada: Lazada đang yêu cầu xác minh':s.blocked?'Cookie Lazada: chưa có phiên sẵn sàng · cập nhật hoặc bật phiên hợp lệ':h.latest_scan_status==='SUCCESS'?'Cookie Lazada: đã lấy giá thành công · '+localTime(h.last_scan_success):h.latest_scan_status?'Cookie Lazada: đã lưu · lượt quét gần nhất bị lỗi':'Cookie Lazada: đã lưu · chưa kiểm tra bằng lượt quét';
 $('#cookie-health').className='connection-state '+(!s.cookieConfigured||s.blocked?'warning':h.latest_scan_status==='SUCCESS'?'good':'warning');
 const lastSent=h.last_telegram_test;
 $('#telebot-health').textContent=!s.telegramConfigured?'Telegram: chưa kết nối':s.telegramError?'Telegram: gửi tin lỗi · '+s.telegramError:t.state==='ok'?'Telegram: đã kết nối @'+t.username+' · bot phản hồi'+(lastSent?' · đã gửi thành công lúc '+localTime(lastSent):' · chưa xác nhận gửi tin thử'):'Telegram: '+(t.message||'đang kiểm tra');
 $('#telebot-health').className='connection-state '+(s.telegramConfigured&&!s.telegramError&&t.state==='ok'?'good':'warning');
}
async function refresh(){if(polling||document.hidden)return;polling=true;try{
 const [s,list,stores]=await Promise.all([api('/status'),api('/products?page='+page),api('/stores')]);products=list.products;lastStatus=s;serverOffset=s.serverTime-Date.now();showConnections(s);if(!cookiesLoaded){await refreshCookies();cookiesLoaded=true;}
 $('#product-count').textContent=s.products;$('#worker-count').textContent=s.workers.filter(w=>w.state==='SCANNING').length+' / '+s.concurrency;$('#queue-count').textContent=s.queue;$('#alert-count').textContent=s.alerts;
 $('#resource').textContent=`${s.memoryMb} MB RAM · ${s.pressure?'Đang bảo vệ tài nguyên':'Hoạt động nhẹ'}`;
 $('#telegram-status').textContent=s.telegramError||(!s.telegramConfigured?'Chưa cấu hình Telegram':`${s.pending_alerts} cảnh báo chờ gửi`);
 $('#connection-status').textContent=s.blocked?'Lazada yêu cầu xác minh. Cập nhật cookie rồi tiếp tục quét.':s.cookieConfigured?'Đã có phiên Lazada · không dùng trình duyệt để quét':'Chưa có cookie Lazada · dữ liệu có thể yêu cầu đăng nhập';
 if(s.error)notice(s.error);else if($('#notice').textContent==='Failed to fetch'||$('#notice').textContent==='Mất kết nối ứng dụng. Đang thử lại…')notice('');
 $('#workers').innerHTML=s.workers.map(w=>`<div class="worker"><span class="dot ${w.state==='SCANNING'?'busy':''}"></span><strong>Worker ${w.id}</strong><span>${w.state==='SCANNING'?(w.job.kind==='DISCOVERY'?'Đang tìm sản phẩm':'Đang quét sản phẩm #'+esc(w.job.id)):'Đang chờ lượt quét'}</span><small>${w.id>s.concurrency?'Tạm nghỉ để giảm tải':w.state==='SCANNING'?'Đang làm việc':'Nghỉ giữa các lượt quét'}</small></div>`).join('');
 $('#products').innerHTML=products.length?products.map(p=>`<tr><td><a target="_blank" rel="noopener noreferrer" href="${esc(p.normalized_url)}">${esc(p.name)}</a><small>${esc(p.source_store_name||(p.source==='TELEGRAM'?'Thêm qua Telegram':'Thêm thủ công'))} · mỗi ${p.scan_interval}s</small></td><td><span class="price">${money(p.lowest_price)}</span><small>${p.top3[0]?.priceKind==='coupon'?'Giá có ưu đãi · giá trước ưu đãi '+money(p.top3[0].basePrice):'Giá bán'}</small><small>${esc(p.lowest_variation||'Chưa quét')} ${p.last_scan_duration?'· '+(p.last_scan_duration/1000).toFixed(2)+'s':''}</small>${p.top3.length>1?`<small>${p.top3.slice(1).map(v=>esc(v.name)+' '+money(v.price)).join(' · ')}</small>`:''}</td><td>${p.min_price==null&&p.max_price==null?'Chỉ theo dõi':`${p.min_price==null?'':money(p.min_price)+' ≤ '}${p.max_price==null?'Giá':'Giá ≤ '+money(p.max_price)}`}</td><td><span class="status ${p.error_code?'error':''}">${esc(p.error_code||({'OUT_OF_STOCK':'Hết hàng','STOCK_UNCONFIRMED':'Chưa xác nhận còn hàng'}[p.last_status])||({'ACTIVE':'Đang theo dõi','PAUSED':'Tạm dừng','BLOCKED':'Cần xác minh'}[p.status])||p.status)}</span><small>${esc(p.error_message||'')}</small><small>${p.last_attempt_duration!=null?'Lượt vừa kết thúc: '+(p.last_attempt_duration/1000).toFixed(2)+'s · '+(p.error_code?'lỗi':'thành công'):''}</small><small class="scan-countdown" data-countdown="${p.id}">${esc(countdown(p))}</small><small>${p.last_scan_at?'Quét gần nhất '+localTime(p.last_scan_at):'Chưa có lượt quét thành công'}</small></td><td><button class="outline" data-action="scan" data-id="${p.id}">Quét lại</button><button class="ghost" data-action="edit" data-id="${p.id}">Sửa</button><button class="ghost" data-action="toggle" data-id="${p.id}">${p.status==='PAUSED'?'Bật':'Dừng'}</button><button class="ghost" data-action="delete" data-id="${p.id}">Xóa</button></td></tr>`).join(''):'<tr><td colspan="5" class="empty">Chưa theo dõi sản phẩm nào. Thêm sản phẩm hoặc cửa hàng để bắt đầu săn giá.</td></tr>';
 $('#stores').innerHTML=stores.length?stores.map(d=>`<div class="store-item"><div><strong>🏪 ${esc(d.store_name)}</strong><p>🔎 ${esc(d.keyword)} · ${esc(d.error_message||'')}</p></div><span class="status ${d.status==='FAILED'?'error':''}">${esc({'COMPLETED':'Hoàn tất','RUNNING':'Đang tìm sản phẩm','PENDING':'Đang chờ','FAILED':'Không thể hoàn tất'}[d.status]||d.status)}</span><div>${d.found_count} tìm thấy · ${d.added_count} mới · ${d.duplicate_count} đã tồn tại</div></div>`).join(''):'<p class="muted">Chưa có lượt tìm sản phẩm.</p>';
 $('#page-label').textContent='Trang '+page;$('#previous').disabled=page<=1;$('#next').disabled=products.length<50;$('#updated').textContent='Cập nhật '+new Date().toLocaleTimeString('vi-VN');tickCountdown();
 }catch(e){if(!$('#login').open){notice(e instanceof TypeError?'Mất kết nối ứng dụng. Đang thử lại…':e.message);$('#app-health').textContent='Ứng dụng: mất kết nối · đang thử lại';}}finally{polling=false;}}
refresh();pollTimer=setInterval(refresh,1000);setInterval(tickCountdown,1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
