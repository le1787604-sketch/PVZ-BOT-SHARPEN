import { Database } from '../packages/database/index.js';
import { config } from '../packages/shared/index.js';
import { decryptCookie,HttpSession } from '../packages/lazada/index.js';
const db=Database.open(config());let session;
try{
 const row=await db.one("SELECT value,updated_at FROM settings WHERE key='lazada_cookie'");const cookie=row?decryptCookie(row.value,process.env.ENCRYPTION_KEY):'';
 const expiry=cookie.match(/(?:^|;\s*)_m_h5_tk=[^;]*_(\d+)/)?.[1];
 const blocked=await db.one("SELECT value,updated_at FROM settings WHERE key='lazada_blocked'");
 const failures=(await db.query('SELECT id,name,error_code,error_message,status FROM products WHERE error_code IS NOT NULL ORDER BY updated_at DESC LIMIT 5')).rows;
 console.log(JSON.stringify({now:new Date().toISOString(),cookieSavedAt:row?.updated_at,cookiePresent:Boolean(cookie),apiTokenExpired:expiry?Number(expiry)<Date.now():null,block:blocked,failures}));
 session=new HttpSession(config(),cookie);try{const fields=await session.detail('https://www.lazada.vn/products/aula-ban-phim-co-khong-day-da-che-do-i13378541841-s116964266234.html');console.log(JSON.stringify({singlePriceRequest:'success',skuCount:fields.skuBase.skus.length}));}catch(e){console.log(JSON.stringify({singlePriceRequest:'failed',code:e.code||e.name,message:e.code?e.message:'Request failed'}));}
}finally{await session?.close();await db.close();}
