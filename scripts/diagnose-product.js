import { Database } from '../packages/database/index.js';
import { config } from '../packages/shared/index.js';
import { HttpSession,decryptCookie,productFields,variationsFrom,LazadaAdapter } from '../packages/lazada/index.js';
const cfg=config(),db=Database.open(cfg);let session;
try{
 const saved=await db.one("SELECT value FROM settings WHERE key='lazada_cookie'");
 const cookie=saved?decryptCookie(saved.value,process.env.ENCRYPTION_KEY):'';
 const product=await db.one('SELECT id,fetch_url,normalized_url FROM products WHERE lazada_product_id=$1',['13378541841']);
 const url=product?.fetch_url||'https://www.lazada.vn/products/aula-ban-phim-co-khong-day-da-che-do-i13378541841-s116964266234.html';
 session=new HttpSession(cfg,cookie);const fields=productFields(await session.get(url));
 console.log(JSON.stringify({cookieConfigured:Boolean(cookie),name:fields.product?.title||fields.product?.name,skuCount:fields.skuBase.skus.length,htmlPriceCount:Object.values(fields.skuInfos).filter(v=>v.price).length}));
 try{console.log(JSON.stringify({variations:[...variationsFrom(fields,url)]}));}catch(e){console.log(JSON.stringify({code:e.code,message:e.message}));}
 const variations=[];for await(const v of new LazadaAdapter(session).scan({fetch_url:url,name:'Kiểm tra'}))variations.push({id:v.id,name:v.name,price:v.price,available:v.available});
 console.log(JSON.stringify({scanPassed:true,variations:variations.sort((a,b)=>a.price-b.price)}));
 const detailed=await session.detail(url);console.log(JSON.stringify({samplePrice:detailed.skuInfos['116964266234']?.price}));
 const dashboard=await db.one('SELECT name,lowest_price,lowest_variation,last_scan_at,last_scan_duration,error_code,error_message FROM products WHERE lazada_product_id=$1',['13378541841']);console.log(JSON.stringify({dashboard}));
}catch(e){console.log(JSON.stringify({code:e.code||e.name,message:e.code?e.message:'Request failed'}));process.exitCode=1;}
finally{await session?.close();await db.close();}
