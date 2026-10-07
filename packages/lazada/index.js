import { Agent, fetch } from 'undici';
import { createDecipheriv, createCipheriv, randomBytes,createHash } from 'node:crypto';
import { AppError, lazadaUrl,productLink } from '../shared/index.js';
import { LazadaTraffic } from './traffic.js';
import { ProductCache } from './cache.js';
export function encryptCookie(cookie,keyHex) {
 const key=Buffer.from(keyHex,'hex'); if(key.length!==32) throw new Error('ENCRYPTION_KEY must be 64 hex characters');
 const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv), data=Buffer.concat([cipher.update(cookie,'utf8'),cipher.final()]);
 return [iv,cipher.getAuthTag(),data].map(v=>v.toString('base64')).join('.');
}
export function decryptCookie(value,keyHex) {
 if(!value) return '';
 try { const [iv,tag,data]=value.split('.').map(v=>Buffer.from(v,'base64')); const key=Buffer.from(keyHex||'','hex');
 const decipher=createDecipheriv('aes-256-gcm',key,iv); decipher.setAuthTag(tag); return Buffer.concat([decipher.update(data),decipher.final()]).toString('utf8');
 } catch { throw new Error('Cannot decrypt Lazada cookie. Check ENCRYPTION_KEY and LAZADA_COOKIE_ENCRYPTED.'); }
}
export function extractJson(html,marker) {
 const at=html.indexOf(marker); if(at<0) return null;
 let start=at+marker.length; while(start<html.length && /[\s=:]/.test(html[start])) start++;
 if(html[start]!=='{' && html[start]!=='[') return null;
 let depth=0,quoted=false,escaped=false;
 for(let i=start;i<html.length;i++) { const c=html[i];
  if(quoted) { if(escaped) escaped=false; else if(c==='\\') escaped=true; else if(c==='"') quoted=false; continue; }
  if(c==='"') quoted=true; else if(c==='{'||c==='[') depth++; else if(c==='}'||c===']') { depth--; if(depth===0) { try{return JSON.parse(html.slice(start,i+1));}catch{return null;} } }
 }
 return null;
}
function fieldsFrom(data) { return data?.data?.root?.fields ?? data?.root?.fields ?? data?.fields ?? data?.data?.fields ?? data; }
export function productFields(text) {
 let data; try {data=JSON.parse(text);}catch{ data=extractJson(text,'__moduleData__'); }
 const root=fieldsFrom(data);const skuBase=root?.skuBase??root?.productOption?.skuBase;
 const fields=root&&skuBase?{...root,skuBase:{...skuBase,props:skuBase.props??skuBase.properties??[]}}:root;
 if(!fields?.skuBase?.skus?.length || !fields?.skuInfos) throw new AppError('INCOMPLETE_VARIATIONS','Lazada chưa trả đầy đủ danh sách phân loại và giá. Không ghi nhận kết quả quét một phần.');
 return fields;
}
export function priceNumber(value) {
 if(typeof value==='number') return Number.isSafeInteger(value)&&value>=0?value:null;
 if(typeof value!=='string') return null;
 const raw=value.trim();
 if(!raw||!/[0-9]/.test(raw))return null;
 // Lazada numeric API values use decimal ASCII; formatted Vietnamese prices use grouped thousands.
 const parsed=/^\d+(\.\d{1,2})?$/.test(raw)?Number(raw):Number(raw.replace(/[. ,₫đVND]/g,''));
 return Number.isSafeInteger(parsed)&&parsed>=0?parsed:null;
}
export function productImage(fields,html='') {
 const gallery=fields?.skuGalleries?.['0']??Object.values(fields?.skuGalleries||{}).find(Array.isArray)??[];
 const candidates=[...gallery.filter(i=>i.type==='img').map(i=>i.src||i.poster),fields?.product?.image,fields?.product?.imageUrl,
  html.match(/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)/i)?.[1],html.match(/<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:image/i)?.[1]];
 for(const value of candidates){if(typeof value!=='string')continue;try{const url=new URL(value.replace(/&amp;/g,'&'),'https://www.lazada.vn');if(url.protocol==='https:'&&!url.username&&!url.password&&['lazcdn.com','slatic.net','lazada.vn'].some(host=>url.hostname===host||url.hostname.endsWith('.'+host)))return url.href;}catch{}}
 return null;
}
export function stockStatus(info){
 const flag=v=>v===true||v==='true'||v===1||v==='1';
 const numeric=v=>{if(typeof v!=='number'&&typeof v!=='string'||String(v).trim()==='')return null;const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;};
 const quantities=[info.stock,info.quantity,info.quantityInfo?.totalQuantity,info.quantity?.totalQuantity,info.quantity?.limit?.max].map(numeric).filter(v=>v!==null);
 if(flag(info.isSoldOut)||flag(info.outOfStock)||quantities.some(v=>v===0)||/hết hàng|out of stock|sold out/i.test(String(info.quantity?.text||'')))return 'OUT_OF_STOCK';
 if(info.operation?.type==='wishlist'||flag(info.operation?.disable)||info.available===false||info.inStock===false)return 'UNAVAILABLE';
 if(quantities.some(v=>v>0)||info.available===true||info.inStock===true)return 'IN_STOCK';
 return 'UNKNOWN';
}
export function *variationsFrom(fields,productUrl) {
 const props=new Map(); for(const prop of fields.skuBase.props||[]) for(const v of prop.values||[]) props.set(`${prop.pid}:${v.vid}`,v.name);
 for(const sku of fields.skuBase.skus) {
  const info=fields.skuInfos[String(sku.skuId)];
  if(!info) throw new AppError('INCOMPLETE_VARIATIONS','Thiếu giá của một phân loại sản phẩm.');
  const basePrice=priceNumber(info.price?.salePrice?.value ?? info.price?.salePrice ?? info.price?.price?.value ?? info.price?.price);
  if(basePrice===null) throw new AppError('INCOMPLETE_VARIATIONS','Giá phân loại không hợp lệ.');
  const couponPrice=info.price?.isShowCoupon===false?null:priceNumber(info.price?.coupon?.priceNumber);
  const hasOffer=couponPrice!==null&&couponPrice<basePrice;
  const price=hasOffer?couponPrice:basePrice;
  const availability=stockStatus(info),available=availability==='IN_STOCK';
  const name=String(sku.propPath||'').split(';').map(v=>props.get(v)||v).filter(Boolean).join(' / ')||'Mặc định';
  const url=new URL(productUrl);url.pathname=url.pathname.replace(/-s\d+(?=\.html$)/,`-s${sku.skuId}`);url.searchParams.set('skuId',sku.skuId);
  yield {id:String(sku.skuId),name,price,basePrice,priceKind:hasOffer?'coupon':'sale',offer:hasOffer?String(info.price.coupon.desc||'Giá có ưu đãi').slice(0,200):null,url:url.href,available,stockStatus:availability};
 }
}
export class HttpSession {
 constructor(cfg,cookie='',fetcher=fetch) { this.cfg=cfg;this.jar=new Map();this.cookieRevision=0;this.cookie=cookie;this.fetcher=fetcher;this.agent=new Agent({connections:1,pipelining:1,keepAliveTimeout:30000});this.traffic=new LazadaTraffic(cfg);this.inflight=new Map(); }
 get cookie(){return [...this.jar].map(([k,v])=>`${k}=${v}`).join('; ');}
 set cookie(value){this.jar.clear();for(const part of String(value||'').split(';')){const at=part.indexOf('=');if(at>0&&this.jar.size<64)this.jar.set(part.slice(0,at).trim(),part.slice(at+1).trim());}this.cookieRevision++;}
 acceptCookies(response,revision){if(revision!==this.cookieRevision)return;for(const value of response.headers.getSetCookie?.()||[]){const part=value.split(';')[0],at=part.indexOf('=');if(at<=0)continue;const key=part.slice(0,at).trim(),v=part.slice(at+1);if(!v||/max-age=0(?:;|$)/i.test(value))this.jar.delete(key);else if(this.jar.has(key)||this.jar.size<64)this.jar.set(key,v);}}
 async readResponse(response,event){
  event.status=response.status;
  if([301,302,303,307,308,401,403].includes(response.status)){await response.body?.cancel();throw new AppError(response.status===401?'AUTH_ERROR':'BLOCKED','Lazada yêu cầu đăng nhập, chuyển trang hoặc xác minh.');}
  if(response.status===429||response.status>=500){
   const retryAfter=response.headers.get('retry-after');let retryAt=0;
   if(retryAfter){const seconds=Number(retryAfter);retryAt=Number.isFinite(seconds)?Date.now()+Math.max(0,seconds)*1000:Date.parse(retryAfter);}
   await response.body?.cancel();const error=new AppError('TRANSIENT',`Lazada tạm thời không phản hồi (${response.status}).`,503);error.retryAt=Number.isFinite(retryAt)?retryAt:0;throw error;
  }
  if(!response.ok){await response.body?.cancel();throw new AppError('UPSTREAM_ERROR',`Lazada trả lỗi ${response.status}.`);}
  const reader=response.body.getReader(),chunks=[];let size=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;event.bytes=size;if(size>this.cfg.maxBytes)throw new AppError('RESPONSE_TOO_LARGE','Dữ liệu Lazada vượt giới hạn bộ nhớ an toàn.');chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks,size).toString('utf8');
 }
 metadata(url,kind){const target=new URL(url),identity=target.pathname.match(/(?:-i|\/i)(\d+)(?:-s(\d+))?\.html$/);return {kind,itemId:identity?.[1]||null,skuId:identity?.[2]||null};}
 runRequest(meta,fn){return this.traffic.run(meta,fn,this.sessionPolicy);}
 async resolveProductLink(value){
  let target=productLink(value);const visited=new Set();
  for(let hop=0;hop<6;hop++){
   if(['www.lazada.vn','lazada.vn'].includes(target.hostname)){
    try{return lazadaUrl(target.href);}catch(error){if(error.code!=='INVALID_URL')throw error;}
   }
   if(visited.has(target.href))throw new AppError('INVALID_URL','Link chia sẻ chuyển hướng vòng lặp. Dùng link sản phẩm khác.');visited.add(target.href);
   const result=await this.runRequest(this.metadata(target.href,'LINK'),async event=>{
    const revision=this.cookieRevision;
    const response=await this.fetcher(target.href,{dispatcher:this.agent,redirect:'manual',signal:AbortSignal.timeout(this.cfg.timeout),headers:{'user-agent':'Mozilla/5.0 (compatible; PriceHunter/1.0)','accept':'text/html,application/json',...(target.hostname==='www.lazada.vn'?{cookie:this.cookie}:{})}});
    event.status=response.status;if(target.hostname==='www.lazada.vn')this.acceptCookies(response,revision);
    if([301,302,303,307,308].includes(response.status)){const location=response.headers.get('location');await response.body?.cancel();if(!location)throw new AppError('INVALID_URL','Link chia sẻ không có địa chỉ sản phẩm.');event.outcome='REDIRECT';return new URL(location,target).href;}
    const text=await this.readResponse(response,event);
    if(/(?:x5sec|punish\/|verify\.lazada|captcha|robot verification)/i.test(text.slice(0,20000)))throw new AppError('BLOCKED','Lazada yêu cầu xác minh khi mở link chia sẻ.');
    const canonical=text.match(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)/i)?.[1]||text.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']canonical/i)?.[1];
    const refresh=text.match(/<meta\b[^>]*content=["'][^"']*url\s*=\s*([^"']+)["'][^>]*>/i)?.[1];
    if(!canonical&&!refresh)throw new AppError('INVALID_URL','Chưa tìm thấy trang sản phẩm trong link này. Mở link và sao chép địa chỉ sản phẩm trên Lazada.');
    return new URL((canonical||refresh).replace(/&amp;/g,'&'),target).href;
   });
   target=productLink(result);
  }
  throw new AppError('INVALID_URL','Link chuyển hướng quá nhiều lần. Dùng địa chỉ trang sản phẩm Lazada.');
 }
 async get(url) {
  // Coalesce simultaneous reads only. Never serve an older price as a fresh scan.
  if(this.inflight.has(url))return this.inflight.get(url);
  const task=this.fetchPage(url);this.inflight.set(url,task);
  try{return await task;}finally{this.inflight.delete(url);}
 }
 async fetchPage(url,probe=false) {
  const target=new URL(url); if(target.protocol!=='https:'||target.hostname!=='www.lazada.vn'||target.port||target.username) throw new AppError('INVALID_URL','Địa chỉ yêu cầu không được phép.');
  for(let attempt=0;;attempt++) {
   try {
    return await this.runRequest({...this.metadata(url,probe?'PROBE':new URL(url).pathname.startsWith('/shop/')?'STORE':'PRODUCT'),probe},async event=>{
     const revision=this.cookieRevision;
     const response=await this.fetcher(url,{dispatcher:this.agent,signal:AbortSignal.timeout(this.cfg.timeout),redirect:'manual',headers:{'user-agent':'Mozilla/5.0 (compatible; PriceHunter/1.0)','accept':'application/json,text/html','accept-language':'vi-VN,vi;q=0.9','cookie':this.cookie}});
     this.acceptCookies(response,revision);const text=await this.readResponse(response,event);
     if(/(?:x5sec|punish\/|verify\.lazada|captcha|robot verification)/i.test(text.slice(0,20000)))throw new AppError('BLOCKED','Lazada yêu cầu xác minh. Quét đã tạm dừng.');
     return text;
    });
   } catch(error) {
    const transient=error.code==='TRANSIENT'||error.name==='TimeoutError'||error.name==='AbortError'||error instanceof TypeError;
    if(probe||!transient||attempt>=this.cfg.retries) throw error;
    // The shared gate applies backoff to every caller, not just this retry.
   }
  }
 }
 async close(){this.traffic.close();await this.agent.close();}
 async detail(productUrl){
  const target=new URL(productUrl);if(target.protocol!=='https:'||target.hostname!=='www.lazada.vn'||target.port||target.username)throw new AppError('INVALID_URL','Địa chỉ yêu cầu không được phép.');
  const ua='Mozilla/5.0 (compatible; PriceHunter/1.0)',appKey='24677475';
  for(let attempt=0;attempt<2;attempt++){
   const fields=await this.runRequest(this.metadata(productUrl,'PRICE'),async event=>{
   const jar=this.jar,revision=this.cookieRevision;
   const data=JSON.stringify({deviceType:'pc',path:target.href,uri:target.pathname.split('/').at(-1).replace(/\.html$/,''),headerParams:JSON.stringify({'user-agent':ua}),cookieParams:JSON.stringify(Object.fromEntries(jar)),requestParams:'{}'});
   const t=String(Date.now()),token=(jar.get('_m_h5_tk')||'').split('_')[0],sign=createHash('md5').update(`${token}&${t}&${appKey}&${data}`).digest('hex');
   const url=new URL('https://acs-m.lazada.vn/h5/mtop.global.detail.web.getdetailinfo/1.0/');
   for(const [k,v] of Object.entries({jsv:'2.7.3',appKey,t,sign,api:'mtop.global.detail.web.getDetailInfo',v:'1.0',type:'originaljson',dataType:'json',H5Request:'true'}))url.searchParams.set(k,v);
   const response=await this.fetcher(url.href,{dispatcher:this.agent,method:'POST',redirect:'manual',signal:AbortSignal.timeout(this.cfg.timeout),headers:{'content-type':'application/x-www-form-urlencoded','user-agent':ua,origin:'https://www.lazada.vn',referer:target.href,cookie:[...jar].map(([k,v])=>`${k}=${v}`).join('; ')},body:new URLSearchParams({data}).toString()});
   this.acceptCookies(response,revision);const text=await this.readResponse(response,event);
   let result;try{result=JSON.parse(text);}catch{throw new AppError('BLOCKED','Lazada yêu cầu xác minh khi lấy giá.');}
   const codes=(result.ret||[]).map(v=>String(v).split('::')[0]);
   if(codes.some(c=>/USER_VALIDATE|RGV|ACCESS_DENIED/i.test(c)))throw new AppError('BLOCKED','Lazada yêu cầu xác minh khi lấy giá.');
   if(codes.some(c=>/TRAFFIC_LIMIT|FREQUENCY_LIMIT|THROTTLED/i.test(c)))throw new AppError('TRANSIENT','Lazada đang giới hạn truy cập. Ứng dụng sẽ tăng thời gian chờ.',503);
   if(codes.some(c=>/TOKEN_EMPTY|TOKEN_EXOIRED|TOKEN_EXPIRED/.test(c))){if(attempt===0&&jar.has('_m_h5_tk')){event.outcome='TOKEN_REFRESH';return null;}throw new AppError('AUTH_ERROR','Phiên Lazada đã hết hạn. Cập nhật cookie để lấy giá.');}
   if(!codes.includes('SUCCESS')||!result.data?.module)throw new AppError('INCOMPLETE_VARIATIONS','Lazada chưa trả đầy đủ dữ liệu giá phân loại.');
   return productFields(typeof result.data.module==='string'?result.data.module:JSON.stringify(result.data.module));
   });
   if(fields)return fields;
  }
 }
}
export class LazadaAdapter {
 constructor(session){this.session=session;this.stores=new Map();this.links=new Map();this.cache=new ProductCache({ttl:session.cfg.productCacheTtl??5000});this.snapshots=new Map();this.cacheRevision=session.cookieRevision;this.metadata=new WeakMap();this.optimization={enabled:session.cfg.metadataCache!==false,metadataTtlMs:session.cfg.metadataTtl??900000,detailOnlyScans:0,metadataRefreshes:0,skuRechecks:0};}
 async resolveProduct(value){
  const target=productLink(value);
  try{return lazadaUrl(target.href);}catch(error){if(error.code!=='INVALID_URL')throw error;}
  const cached=this.links.get(target.href);if(cached?.expires>Date.now())return cached.product;
  const product=await this.withSession(session=>session.resolveProductLink(target.href));
  if(this.links.size>=100)this.links.delete(this.links.keys().next().value);
  this.links.set(target.href,{product,expires:Date.now()+3600000});return product;
 }
 async *scan(product) {
  const snapshot=await this.snapshot(product);
  for(const v of snapshot.variations)yield {...v,cached:snapshot.cached,observedAt:snapshot.observedAt};
 }
 async snapshot(product){
  if(this.cacheRevision!==this.session.cookieRevision){this.cache.clear();this.cacheRevision=this.session.cookieRevision;}
  const key=String(product.lazada_product_id),cached=this.cache.get(key);
  if(cached)return {...cached,cached:true};
  if(this.snapshots.has(key)){const result=await this.snapshots.get(key);return {...result,cached:true};}
  const revision=this.session.cookieRevision,task=this.loadSnapshot(product);this.snapshots.set(key,task);
  try{const result=await task;if(revision!==this.session.cookieRevision)throw new AppError('TRANSIENT','Phiên Lazada đã thay đổi. Lượt sau sẽ dùng phiên mới.',503);this.cache.set(key,result);return {...result,cached:false};}finally{this.snapshots.delete(key);}
 }
 async loadSnapshot(product) {
  return this.withSession(session=>this.loadSessionSnapshot(product,session));
 }
 async withSession(fn) {
  const entry=this.cookiePool?.choose()??{session:this.session};
  try{const result=await fn(entry.session);await this.cookiePool?.record(entry);return result;}
  catch(error){await this.cookiePool?.record(entry,error);throw error;}
 }
 async loadSessionSnapshot(product,session) {
  const productUrl=product.fetch_url??product.normalized_url;
  const enabled=session.cfg.metadataCache!==false;
  let metadata=this.metadata.get(session);
  if(!metadata){metadata=new ProductCache({ttl:session.cfg.metadataTtl??900000,maxEntries:100,maxBytes:1048576});this.metadata.set(session,metadata);}
  const previous=enabled?metadata.get(productUrl):null;
  const saved=previous?.revision===session.cookieRevision?previous:null;
  const ids=f=>new Set(f.skuBase.skus.map(s=>String(s.skuId)));
  const sameIds=(a,b)=>a.size===b.size&&[...a].every(id=>b.has(id));
  let text='',fields,detailed=null,refresh=!saved;
  if(saved){
   // Cache only identity/name/image. Price and stock always come from this new API response.
   detailed=await session.detail(productUrl);
   refresh=!sameIds(new Set(saved.skuIds),ids(detailed));
   if(refresh)this.optimization.skuRechecks++;
   else{fields=detailed;this.optimization.detailOnlyScans++;}
  }
  if(refresh){
   text=await session.get(productUrl);fields=productFields(text);
   const missingPrice=fields.skuBase.skus.some(sku=>{const p=fields.skuInfos[String(sku.skuId)]?.price;return priceNumber(p?.salePrice?.value??p?.salePrice??p?.price?.value??p?.price)===null;});
   if(detailed||missingPrice){detailed??=await session.detail(productUrl);if(!sameIds(ids(fields),ids(detailed)))throw new AppError('INCOMPLETE_VARIATIONS','Danh sách phân loại và dữ liệu giá không khớp. Không ghi nhận kết quả quét một phần.');fields=detailed;}
   this.optimization.metadataRefreshes++;
  }
  const name=fields.product?.title ?? fields.product?.name ?? saved?.name ?? product.name;
  const imageUrl=productImage(fields,text)??saved?.imageUrl??null;
  const variations=[...variationsFrom(fields,productUrl)].map(v=>({...v,productName:String(name).slice(0,250),imageUrl}));
  // Do not retain price fields, and do not extend metadata TTL on detail-only scans.
  if(enabled&&refresh)metadata.set(productUrl,{revision:session.cookieRevision,skuIds:[...ids(fields)],name:String(name).slice(0,250),imageUrl});
  return {variations,observedAt:Date.now()};
 }
 async resolveStore(value) {
  const {url}=lazadaUrl(value,'store'); const cached=this.stores.get(url); if(cached&&cached.expires>Date.now())return cached.store;
  const text=await this.withSession(session=>session.get(url));
  const id=text.match(/"(?:sellerId|seller_id|shopId)"\s*:\s*"?(\d+)/)?.[1];
  const name=text.match(/"(?:sellerName|shopName|storeName)"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1];
  if(!id||!name)throw new AppError('STORE_UNAVAILABLE','Không thể xác định cửa hàng. Vui lòng kiểm tra link hoặc cập nhật cookie.');
  let decoded;try{decoded=JSON.parse(`"${name}"`);}catch{decoded=name;}
  const store={url,id,name:String(decoded).slice(0,200)};
  if(this.stores.size>=32) this.stores.delete(this.stores.keys().next().value);
  this.stores.set(url,{store,expires:Date.now()+30000});return store;
 }
 async discoveryPage(store,page) {
  const url=new URL(store.store_url); url.searchParams.set('q',store.keyword); url.searchParams.set('page',page); url.searchParams.set('ajax','true');
  const text=await this.withSession(session=>session.get(url.href)); let data;try{data=JSON.parse(text);}catch{data=extractJson(text,'__moduleData__');}
  const root=data?.mods??data?.data?.mods;
  const items=root?.listItems;
  if(!Array.isArray(items))throw new AppError('STORE_UNAVAILABLE','Lazada không trả kết quả tìm kiếm cửa hàng hợp lệ.');
  const meta=data?.mainInfo??data?.data?.mainInfo;
  const total=Number(meta?.totalResults),pageSize=Number(meta?.pageSize);
  if(meta?.totalResults==null||!Number.isSafeInteger(total)||total<0||meta?.pageSize==null||!Number.isInteger(pageSize)||pageSize<1||pageSize>100)throw new AppError('INCOMPLETE_DISCOVERY','Không xác định được phân trang cửa hàng; dừng để tránh bỏ sót sản phẩm.');
  if(meta.page!=null&&Number(meta.page)!==Number(page))throw new AppError('INCOMPLETE_DISCOVERY','Lazada trả sai trang cửa hàng.');
  if(meta.sellerId!=null&&String(meta.sellerId)!==String(store.store_id))throw new AppError('INCOMPLETE_DISCOVERY','Kết quả phân trang không thuộc cửa hàng đã chọn.');
  const expected=Math.max(0,Math.min(pageSize,total-(page-1)*pageSize));
  if(items.length!==expected)throw new AppError('INCOMPLETE_DISCOVERY','Số sản phẩm và thông tin phân trang không khớp; không xác nhận hoàn tất.');
  const products=[];
  for(const item of items) {
   // Require seller identity on every item; never import global/recommended products.
   const seller=String(item.sellerId??item.seller_id??item.shopId??'');
   if(seller!==String(store.store_id))throw new AppError('INCOMPLETE_DISCOVERY','Trang chứa sản phẩm ngoài cửa hàng; không thể xác minh phân trang chính xác.');
   const name=String(item.name??item.title??''); if(!name.toLocaleLowerCase('vi').includes(store.keyword.toLocaleLowerCase('vi')))continue;
   try {const canonical=lazadaUrl(new URL(item.productUrl??item.url,url).href); products.push({lazada_product_id:canonical.id,normalized_url:canonical.url,fetch_url:canonical.fetchUrl,name});}catch{throw new AppError('INCOMPLETE_DISCOVERY','Trang cửa hàng có link sản phẩm không hợp lệ.');}
  }
  return {products,hasMore:page*pageSize<total,pageSize,total};
 }
}
