import puppeteer from 'puppeteer-core';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {productFields,variationsFrom,priceNumber,productImage} from '../packages/lazada/index.js';
import {config,lazadaUrl,AppError,sleep} from '../packages/shared/index.js';
const contextChanged=e=>/Execution context was destroyed|Cannot find context/i.test(e.message);
const notify=state=>{if(process.send)process.send({type:'verification',state});};
async function visible(page,selector){return page.evaluate(s=>{const e=document.querySelector(s);if(!e)return false;const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>0&&r.height>0&&c.display!=='none'&&c.visibility!=='hidden'&&Boolean(e.textContent?.trim());},selector);}
async function monitorAndPauseForVerification(page,priceSelector){
 let waiting=false;
 for(;;){
  if(page.isClosed())throw new AppError('BROWSER_CLOSED','Cửa sổ Chrome đã đóng.');
  try{
   const f=await page.$('iframe[src*="recaptcha"]');const hasFrame=Boolean(f);await f?.dispose();
   if(hasFrame&&!waiting){waiting=true;notify('waiting');console.error('[TẠM DỪNG] Hãy tự xác minh trong Chrome.');}
   if(!waiting)return;
   if(!hasFrame&&await visible(page,priceSelector)){notify('ready');console.error('[TIẾP TỤC] Kiểm tra lại giá và tồn kho.');return;}
  }catch(e){if(!contextChanged(e))throw e;}
  await sleep(3000);
 }
}
async function readDom(page,target,selector){
 if(!await visible(page,selector))throw new AppError('INCOMPLETE_VARIATIONS','Phần giá chưa hiển thị.');
 if(lazadaUrl(page.url()).id!==target.id)throw new AppError('INCOMPLETE_VARIATIONS','Trang đã chuyển sang sản phẩm khác.');
 const price=await page.$eval('.pdp-v2-product-price-content-salePrice-amount, .pdp-price',e=>e.textContent.trim()).catch(()=>null);
 if(priceNumber(price)===null)throw new AppError('INCOMPLETE_VARIATIONS','Giá hiển thị không hợp lệ.');
 const module=await page.evaluate(()=>window.__moduleData__??null),html=await page.content();
 const fields=productFields(module?JSON.stringify(module):html);
 const values=[...variationsFrom(fields,target.url)];
 if(!values.length||values.some(v=>!['IN_STOCK','OUT_OF_STOCK','UNAVAILABLE'].includes(v.stockStatus)))throw new AppError('STOCK_UNCONFIRMED','Chưa xác nhận tồn kho của tất cả phân loại.');
 const name=String(fields.product?.title??fields.product?.name??'Sản phẩm kiểm tra').slice(0,250),imageUrl=productImage(fields,html);
 return values.map(v=>({...v,productName:name,imageUrl}));
}
let browser;let stopping=false;
const stop=async()=>{if(stopping)return;stopping=true;await browser?.close().catch(()=>{});process.exit(2);};
process.on('message',m=>{if(m?.type==='stop')void stop();});
process.once('SIGINT',stop);process.once('SIGTERM',stop);
try{
 const target=lazadaUrl(process.argv[2]);
 if(process.argv.includes('--provided-url')){const u=new URL(process.argv[2]);u.hostname='www.lazada.vn';u.hash='';target.url=u.href;target.fetchUrl=u.href;}
 const cfg=config(),selector='.pdp-mod-product-price, .pdp-mod-product-price-v2';
 const executablePath=[cfg.browserExecutable,process.env.ProgramFiles&&path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),process.env['ProgramFiles(x86)']&&path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe')].filter(Boolean).find(existsSync);
 if(!executablePath)throw new AppError('BROWSER_CONFIG','Không tìm thấy Chrome. Cấu hình BROWSER_EXECUTABLE_PATH.');
 const profile=cfg.browserProfile||(process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'LazadaPriceHunter/browser-check-profile'));
 if(!profile)throw new AppError('BROWSER_CONFIG','Cấu hình BROWSER_PROFILE_DIR ngoài mã nguồn.');
 browser=await puppeteer.launch({executablePath,userDataDir:profile,headless:false,defaultViewport:null});
 if(process.env.HUNTER_BROWSER_COOKIE){
  const cookies=process.env.HUNTER_BROWSER_COOKIE.split(';').map(p=>{const i=p.indexOf('=');return i>0?{name:p.slice(0,i).trim(),value:p.slice(i+1).trim(),domain:'.lazada.vn',path:'/',secure:true}:null;}).filter(Boolean);
  if(cookies.length)await browser.defaultBrowserContext().setCookie(...cookies);
 }
 const page=await browser.newPage(),start=Date.now();
 const response=await page.goto(target.fetchUrl||target.url,{waitUntil:'domcontentloaded',timeout:30000});
 const httpStatus=response?.status()??null;
 if(httpStatus===429||httpStatus>=500)throw new AppError('TRANSIENT','Trang Lazada tạm thời giới hạn hoặc không phản hồi.',503);
 await monitorAndPauseForVerification(page,selector);
 let values,lastError,remaining=15000;
 while(remaining>0){
  await monitorAndPauseForVerification(page,selector);const at=Date.now();
  try{values=await readDom(page,target,selector);break;}catch(e){if(!contextChanged(e)&&!['INCOMPLETE_VARIATIONS','STOCK_UNCONFIRMED'].includes(e.code))throw e;lastError=e;}
  await sleep(500);remaining-=Date.now()-at;
 }
 if(!values)throw lastError?.code?lastError:new AppError('INCOMPLETE_VARIATIONS','Không đọc được giá và tồn kho đầy đủ.');
 await monitorAndPauseForVerification(page,selector);values=await readDom(page,target,selector);
 const result={ok:true,variations:values.length,stored:false};
 if(process.argv.includes('--snapshot'))result.snapshot={productId:target.id,variations:values,observedAt:Date.now(),pageElapsedMs:Date.now()-start,httpStatus};
 console.log(JSON.stringify(result));
}catch(e){console.log(JSON.stringify({ok:false,code:e.code||e.name,message:e.code?e.message:'Không kết nối được Lazada.',stored:false}));process.exitCode=2;}
finally{await browser?.close().catch(()=>{});process.disconnect?.();}
