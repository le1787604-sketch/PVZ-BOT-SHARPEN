import { HttpSession,extractJson } from '../packages/lazada/index.js';
import { config,lazadaUrl } from '../packages/shared/index.js';
const session=new HttpSession(config());
try {
 const text=await session.get(lazadaUrl(process.argv[2]).fetchUrl);
 console.log(JSON.stringify({bytes:Buffer.byteLength(text),title:text.match(/<title[^>]*>([^<]*)/i)?.[1],markers:['__moduleData__','skuBase','skuInfos','pdpData','__NEXT_DATA__','baxia','_____tmd_____'].filter(s=>text.includes(s)),scriptSources:[...text.matchAll(/<script[^>]+src=["']([^"']+)/gi)].slice(0,15).map(m=>new URL(m[1],process.argv[2]).pathname)}));
 const data=extractJson(text,'__moduleData__');const paths=[];let visited=0;
 function find(value,path='',depth=0){if(!value||typeof value!=='object'||depth>10||visited++>20000)return;for(const [k,v] of Object.entries(value)){if(['skuBase','skuInfos','skus','fields'].includes(k))paths.push({path:path+'.'+k,keys:Object.keys(v||{}).slice(0,15)});find(v,path+'.'+k,depth+1);}}
 find(data);const fields=data?.data?.root?.fields;console.log(JSON.stringify({parsed:Boolean(data),rootKeys:Object.keys(data||{}),skuPaths:paths.filter(p=>/sku/i.test(p.path)),skuBase:fields?.productOption?.skuBase,skuInfo:Object.entries(fields?.skuInfos||{}).slice(0,2).map(([id,v])=>({id,keys:Object.keys(v),price:v.price,stock:v.stock,quantity:v.quantity,quantityInfo:v.quantityInfo,isSoldOut:v.isSoldOut})),seller:fields?.seller,productKeys:Object.keys(fields?.product||{})}));
 console.log(JSON.stringify({variables:[...text.matchAll(/(?:var\s+|window\.)([a-zA-Z_][\w]*)\s*=/g)].map(m=>m[1]).filter((v,i,a)=>a.indexOf(v)===i).slice(0,50),priceContexts:[...text.matchAll(/"(?:salePrice|price|originalPrice)"\s*:/g)].slice(0,5).map(m=>text.slice(m.index,m.index+150))}));
 console.log(JSON.stringify({globalConfig:fields?.globalConfig,apiNames:[...text.matchAll(/mtop\.[a-zA-Z0-9_.]+/g)].map(m=>m[0]).filter((v,i,a)=>a.indexOf(v)===i),detailScriptSources:[...text.matchAll(/<script[^>]+src=["']([^"']+)/gi)].map(m=>m[1]).filter(v=>/pdp|detail/i.test(v)).map(v=>new URL(v,process.argv[2]).href)}));
 const apiAt=text.indexOf('mtop.global.detail.web.getDetailInfo');console.log(JSON.stringify({detailCall:apiAt<0?null:text.slice(apiAt-6200,apiAt+300),mtopSources:[...text.matchAll(/<script[^>]+src=["']([^"']+)/gi)].map(m=>m[1]).filter(v=>/mtop/i.test(v)),appKeys:[...text.matchAll(/appKey["']?\s*[:=]\s*["']?(\d+)/gi)].map(m=>m[1])}));
}catch(e){console.log(JSON.stringify({code:e.code||e.name}));}finally{await session.close();}
