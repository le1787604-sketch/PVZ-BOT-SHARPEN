import puppeteer from 'puppeteer-core';
import { AppError,sleep,lazadaUrl,productLink } from '../shared/index.js';
import { LazadaAdapter,productFields,productImage,variationsFrom } from './index.js';

// Ordinary visible Chrome: no stealth flags, fingerprint changes or CAPTCHA clicks.
export class BrowserLazadaAdapter extends LazadaAdapter {
 constructor(session){super(session);this.engine='browser';this.browser=null;this.page=null;this.latest=null;this.challenge=false;this.generation=0;this.state='STARTING';this.optimization={enabled:false,mode:'browser'};}
 async start(){
  if(this.browser?.connected)return;
  if(!this.session.cfg.browserExecutable||!this.session.cfg.browserProfile)throw new AppError('BROWSER_CONFIG','Cần cấu hình đường dẫn Chrome và thư mục phiên trình duyệt.');
  this.browser=await puppeteer.launch({executablePath:this.session.cfg.browserExecutable,userDataDir:this.session.cfg.browserProfile,headless:false,defaultViewport:null});
  this.page=await this.browser.newPage();
  this.page.on('response',response=>this.capture(response).catch(()=>{}));
  this.browser.on('disconnected',()=>{this.state='CLOSED';this.page=null;});
  this.state='READY';
 }
 async capture(response){
  if(!/\/mtop\.global\.detail\.web\.getdetailinfo\//i.test(response.url()))return;
  const generation=this.generation;
  const length=Number(response.headers()['content-length']||0);if(length>this.session.cfg.maxBytes)return;
  const text=await response.text();if(generation!==this.generation||Buffer.byteLength(text)>this.session.cfg.maxBytes)return;
  if(/FAIL_SYS_USER_VALIDATE|RGV587|FAIL_SYS_SESSION_EXPIRED/i.test(text)){this.latest=null;this.challenge=true;return;}
  let data;try{data=JSON.parse(text);}catch{return;}
  const module=data?.data?.module;if(!module)return;
  const fields=productFields(typeof module==='string'?module:JSON.stringify(module));
  // Validate all SKU prices and availability before accepting this response.
  [...variationsFrom(fields,this.page.url())];
  this.latest=fields;this.challenge=false;
 }
 async visibleVerification(){
  if(!this.page||this.page.isClosed())throw new AppError('BROWSER_CLOSED','Cửa sổ Chrome đã đóng. Khởi động lại chế độ trình duyệt.');
  return this.page.evaluate(()=>{
   const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';};
   return [...document.querySelectorAll('iframe[src*="recaptcha"],iframe[src*="captcha"],#nc_1_wrapper')].some(visible)||/\/captcha|\/punish|\/verify/.test(location.pathname);
  });
 }
 async currentFields(){
  if(await this.visibleVerification()||this.challenge)throw new AppError('BLOCKED','Hãy tự xác minh trong cửa sổ Chrome rồi bấm Tiếp tục quét.');
  if(this.latest)return this.latest;
  const module=await this.page.evaluate(()=>window.__moduleData__??null);
  if(module){try{const fields=productFields(JSON.stringify(module));[...variationsFrom(fields,this.page.url())];return fields;}catch{}}
  throw new AppError('INCOMPLETE_VARIATIONS','Trang trình duyệt chưa có đầy đủ giá và tồn kho của các phân loại.');
 }
 async loadSnapshot(product){
  const target=product.fetch_url||product.normalized_url;
  return this.session.traffic.run({kind:'BROWSER_NAV',itemId:String(product.lazada_product_id),skuId:null},async event=>{
   await this.start();this.generation++;this.latest=null;this.challenge=false;this.state='SCANNING';
   try{
    const response=await this.page.goto(target,{waitUntil:'domcontentloaded',timeout:30000});event.status=response?.status()??null;
    if(event.status===429)throw new AppError('TRANSIENT','Lazada giới hạn yêu cầu trình duyệt.',503);
    if(event.status>=500)throw new AppError('TRANSIENT','Trang Lazada tạm thời không phản hồi.',503);
    const deadline=Date.now()+15000;let fields,lastError;
    while(Date.now()<deadline){
     try{fields=await this.currentFields();break;}catch(e){if(e.code==='BLOCKED'||e.code==='BROWSER_CLOSED')throw e;lastError=e;}
     await sleep(500);
    }
    if(!fields)throw lastError||new AppError('INCOMPLETE_VARIATIONS','Chưa đọc được giá từ trình duyệt.');
    // A navigation to another product must never become this product's price.
    if(lazadaUrl(this.page.url()).id!==String(product.lazada_product_id))throw new AppError('INCOMPLETE_VARIATIONS','Trang đã chuyển sang sản phẩm khác.');
    const name=fields.product?.title??fields.product?.name??product.name;
    const imageUrl=productImage(fields,await this.page.content());
    const variations=[...variationsFrom(fields,target)].map(v=>({...v,productName:String(name).slice(0,250),imageUrl}));
    this.state='READY';return {variations,observedAt:Date.now()};
   }catch(e){this.state=e.code==='BLOCKED'?'WAITING_FOR_VERIFICATION':'ERROR';if(e.name==='TimeoutError')throw new AppError('TRANSIENT','Trang trình duyệt tải quá lâu.',503);throw e;}
  });
 }
 async confirmManualVerification(){
  if(this.state!=='WAITING_FOR_VERIFICATION')return;
  await this.currentFields();this.state='READY';
 }
 async resolveProduct(value){return lazadaUrl(productLink(value).href);}
 async resolveStore(){throw new AppError('BROWSER_UNSUPPORTED','Chế độ trình duyệt hiện hỗ trợ theo dõi link sản phẩm trực tiếp.');}
 async discoveryPage(){throw new AppError('BROWSER_UNSUPPORTED','Tìm sản phẩm cửa hàng chưa có trong chế độ trình duyệt.');}
 status(){return {engine:this.engine,state:this.state,manualVerification:this.state==='WAITING_FOR_VERIFICATION'};}
 async close(){await this.browser?.close();}
}
