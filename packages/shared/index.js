import { z } from 'zod';
export class AppError extends Error {
  constructor(code, message, status = 422) { super(message); this.code = code; this.status = status; }
}
export function productLink(value){
 const text=String(value||'').trim();let raw=text.match(/https?:\/\/[^\s<>"']+/i)?.[0]||text;
 if(/^(?:[a-z0-9-]+\.)*lazada\.(?:vn|com)\//i.test(raw))raw='https://'+raw;
 let url;try{url=new URL(raw);}catch{throw new AppError('INVALID_URL','Dán link sản phẩm Lazada hoặc link chia sẻ/rút gọn Lazada.');}
 if(url.protocol==='http:')url.protocol='https:';
 const host=url.hostname.toLowerCase();
 if(url.protocol!=='https:'||url.username||url.password||url.port||!(host==='lazada.vn'||host.endsWith('.lazada.vn')||['s.lazada.com','c.lazada.com'].includes(host)))throw new AppError('INVALID_URL','Chỉ nhận link sản phẩm hoặc link chia sẻ của Lazada Việt Nam.');
 url.hash='';return url;
}
export function lazadaUrl(value, kind = 'product') {
  let u; try { u = kind==='product'?productLink(value):new URL(value); } catch(error) { if(error instanceof AppError)throw error;throw new AppError('INVALID_URL', 'Link Lazada không hợp lệ.'); }
  if (u.protocol !== 'https:' || !['www.lazada.vn', 'lazada.vn'].includes(u.hostname) || u.username || u.password || u.port)
    throw new AppError('INVALID_URL', 'Chỉ nhận link HTTPS của Lazada Việt Nam.');
  u.hostname = 'www.lazada.vn'; u.hash = '';
  if(kind==='product'){
    u.pathname=u.pathname.replace(/\.html\/$/,'.html');
    const item=u.searchParams.get('itemId')||u.searchParams.get('productId')||u.searchParams.get('item_id'),sku=u.searchParams.get('skuId');
    if(!/(?:-i|\/i)\d+(?:-s\d+)?\.html$/.test(u.pathname)&&/^\d+$/.test(item||'')&&/^\/(?:products?|product-detail)(?:[/.]|$)/.test(u.pathname))u.pathname=`/products/product-i${item}${/^\d+$/.test(sku||'')?'-s'+sku:''}.html`;
  }
  u.search = '';
  if (kind === 'product') {
    const id = u.pathname.match(/(?:-i|\/i)(\d+)(?:-s\d+)?\.html$/)?.[1];
    if (!id) throw new AppError('INVALID_URL', 'Dùng link sản phẩm đầy đủ dạng -i…html.');
    return { id, url: `https://www.lazada.vn/products/product-i${id}.html`,fetchUrl:u.href };
  }
  if (!/^\/shop\/[a-z0-9-]+\/?$/i.test(u.pathname)) throw new AppError('INVALID_URL', 'Dùng link cửa hàng dạng lazada.vn/shop/ten-shop/.');
  u.pathname = u.pathname.replace(/\/?$/, '/'); return { url: u.href };
}
export const boundsSchema = z.object({ min_price: z.number().int().nonnegative().nullable().optional(), max_price: z.number().int().nonnegative().nullable().optional() }).refine(v => v.min_price == null || v.max_price == null || v.min_price <= v.max_price, 'Giá đáy phải nhỏ hơn hoặc bằng giá trần.');
export const affiliateUrlSchema=z.preprocess(v=>typeof v==='string'?(v.trim()||null):v,z.string().max(2048).url('Link affiliate không hợp lệ.').refine(v=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}},'Link affiliate cần bắt đầu bằng https://.').nullable().optional());
export const productSchema = boundsSchema.safeExtend({ url: z.string().max(4096),affiliate_url:affiliateUrlSchema, scan_interval: z.number().int().min(10).max(86400).default(30) });
export const productEditSchema = boundsSchema.safeExtend({ affiliate_url:affiliateUrlSchema,scan_interval: z.number().int().min(10).max(86400).default(30) });
export const storeSchema = boundsSchema.safeExtend({ url: z.string().max(2048), keyword: z.string().trim().min(1).max(100), scan_interval: z.number().int().min(10).max(86400).default(30) });
export function priceMatches(price, min, max) { return (min != null || max != null) && (min == null || price >= Number(min)) && (max == null || price <= Number(max)); }
export function keepTop3(top, variation) { top.push(variation); top.sort((a,b) => a.price-b.price || String(a.id).localeCompare(String(b.id))); if (top.length > 3) top.pop(); }
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export function config(env = process.env) {
  const number = (key, fallback, min, max) => { const n = Number(env[key] ?? fallback); if (!Number.isFinite(n) || n < min || n > max) throw new Error(`Invalid ${key}`); return Math.floor(n); };
  if(!['http','browser','browser-script'].includes(env.SCAN_ENGINE||'http'))throw new Error('Invalid SCAN_ENGINE');
  return { databaseUrl: env.DATABASE_URL, dbSsl: env.DATABASE_SSL === 'true', adminToken: env.ADMIN_TOKEN,
    scanEngine:env.SCAN_ENGINE||'http',browserExecutable:env.BROWSER_EXECUTABLE_PATH,browserProfile:env.BROWSER_PROFILE_DIR,
    browserScanTimeout:number('BROWSER_SCAN_TIMEOUT_MS',90000,1000,180000),
    maxWorkers: number('MAX_CONCURRENT_SCANS',2,1,2), timeout: number('REQUEST_TIMEOUT_MS',10000,100,60000), retries: number('MAX_RETRIES',2,0,2),
    maxBytes: number('MAX_RESPONSE_BYTES',2097152,1024,4194304), interval: number('DEFAULT_SCAN_INTERVAL_SECONDS',30,10,86400),
    lazadaGap: number('LAZADA_REQUEST_GAP_MS',5000,1000,60000), lazadaRequestsPerMinute: number('LAZADA_MAX_REQUESTS_PER_MINUTE',12,1,60), lazadaBackoffBase: number('LAZADA_BACKOFF_BASE_MS',5000,1000,60000), lazadaBackoffMax: number('LAZADA_BACKOFF_MAX_MS',300000,60000,3600000),
    lazadaCircuitCooldown: number('LAZADA_CIRCUIT_COOLDOWN_MS',900000,900000,3600000), productCacheTtl: number('PRODUCT_CACHE_TTL_MS',5000,1000,10000),
    metadataCache: env.ENABLE_METADATA_CACHE !== 'false', metadataTtl: number('PRODUCT_METADATA_TTL_MS',900000,60000,3600000),
    memoryMb: number('MEMORY_LIMIT_MB',512,64,4096), lagMs: number('EVENT_LOOP_LAG_MS',150,10,5000), adaptive: env.ENABLE_ADAPTIVE_CONCURRENCY !== 'false',
    history: env.ENABLE_PRICE_HISTORY !== 'false', priceRetention: number('PRICE_HISTORY_RETENTION_DAYS',7,1,90), scanRetention: number('SCAN_HISTORY_RETENTION_DAYS',7,1,90),
    telegramToken: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID, telegramInterval: number('TELEGRAM_MIN_INTERVAL_MS',1000,50,60000) };
}
