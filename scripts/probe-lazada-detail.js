// Inspect the HTTP API used by Lazada's public PDP/SDK.
// --stored-cookie uses the encrypted, user-supplied session from application settings.
// Does not read browser cookies, solve challenges, or store any product.
import { fetch } from 'undici';
import { createHash } from 'node:crypto';
import { lazadaUrl } from '../packages/shared/index.js';
import { productFields,variationsFrom } from '../packages/lazada/index.js';
import { Database } from '../packages/database/index.js';
import { config } from '../packages/shared/index.js';
import { decryptCookie } from '../packages/lazada/index.js';
const page=lazadaUrl(process.argv[2]).fetchUrl,jar=new Map(),ua='Mozilla/5.0 (compatible; PriceHunter/1.0)';
if(process.argv.includes('--stored-cookie')){const db=Database.open(config());try{const profile=process.argv.find(v=>v.startsWith('--cookie-profile='))?.split('=')[1];if(profile&&!/^\d+$/.test(profile))throw new Error('Invalid cookie profile');const row=profile?await db.one('SELECT encrypted_cookie AS value FROM lazada_cookies WHERE id=$1',[profile]):await db.one("SELECT value FROM settings WHERE key='lazada_cookie'");const cookie=row?decryptCookie(row.value,process.env.ENCRYPTION_KEY):'';for(const p of cookie.split(';')){const at=p.indexOf('=');if(at>0)jar.set(p.slice(0,at).trim(),p.slice(at+1).trim());}}finally{await db.close();}}
const receive=response=>{for(const value of response.headers.getSetCookie()){const part=value.split(';')[0],at=part.indexOf('=');if(at>0&&jar.size<64)jar.set(part.slice(0,at),part.slice(at+1));}};
async function body(response){const reader=response.body.getReader(),chunks=[];let size=0;try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2097152)throw new Error('RESPONSE_TOO_LARGE');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}return Buffer.concat(chunks).toString('utf8');}
for(let attempt=0;attempt<2;attempt++){
 const payload=JSON.stringify({deviceType:'pc',path:page,uri:new URL(page).pathname.split('/').at(-1).replace(/\.html$/,''),headerParams:JSON.stringify({'user-agent':ua}),cookieParams:JSON.stringify(Object.fromEntries(jar)),requestParams:'{}'});
 const t=String(Date.now()),appKey='24677475',token=(jar.get('_m_h5_tk')||'').split('_')[0];
 const sign=createHash('md5').update(`${token}&${t}&${appKey}&${payload}`).digest('hex');
 const url=new URL('https://acs-m.lazada.vn/h5/mtop.global.detail.web.getdetailinfo/1.0/');
 for(const [k,v] of Object.entries({jsv:'2.7.3',appKey,t,sign,api:'mtop.global.detail.web.getDetailInfo',v:'1.0',type:'originaljson',dataType:'json',H5Request:'true'}))url.searchParams.set(k,v);
 const response=await fetch(url,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/x-www-form-urlencoded','user-agent':ua,origin:'https://www.lazada.vn',referer:page,cookie:[...jar].map(([k,v])=>`${k}=${v}`).join('; ')},body:new URLSearchParams({data:payload}).toString()});
 receive(response);const text=await body(response);let data;try{data=JSON.parse(text);}catch{console.log(JSON.stringify({status:response.status,json:false,stopped:true}));break;}
 const codes=(data.ret||[]).map(s=>String(s).split('::')[0]);console.log(JSON.stringify({status:response.status,codes,hasModule:Boolean(data.data?.module),hasSession:jar.has('_m_h5_tk')}));
 if(data.data?.module){try{const fields=productFields(typeof data.data.module==='string'?data.data.module:JSON.stringify(data.data.module)),variations=[...variationsFrom(fields,page)];console.log(JSON.stringify({complete:true,name:fields.product?.title,variations:variations.map(v=>({id:v.id,name:v.name,price:v.price,available:v.available}))}));}catch(e){console.log(JSON.stringify({complete:false,code:e.code||e.name}));}break;}
 if(!codes.some(c=>['FAIL_SYS_TOKEN_EMPTY','FAIL_SYS_TOKEN_EXOIRED','FAIL_SYS_TOKEN_EXPIRED'].includes(c))||!jar.has('_m_h5_tk'))break;
}
