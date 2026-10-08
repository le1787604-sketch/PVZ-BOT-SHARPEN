import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {LazadaAdapter} from './index.js';
import {AppError,sleep,lazadaUrl,productLink} from '../shared/index.js';
const script=fileURLToPath(new URL('../../scripts/check-lazada.js',import.meta.url));

export class ScriptLazadaAdapter extends LazadaAdapter {
 constructor(session){super(session);this.children=new Map();this.seeded=new Map();this.samples=[];this.closed=false;this.engine='browser-script';this.optimization={enabled:false,mode:'script'};}
 get manualWaiting(){return [...this.children.values()].some(w=>w.waiting);}
 status(){return {engine:this.engine,state:this.manualWaiting?'WAITING_FOR_VERIFICATION':this.children.size?'SCANNING':'READY',manualVerification:this.manualWaiting,activeProcesses:this.children.size,pageSamples:this.samples.length,pageP95Ms:this.pageP95(),workers:[...this.children.values()].map(w=>({slot:w.slot,productId:w.productId,waiting:w.waiting}))};}
 pageP95(){const s=[...this.samples].sort((a,b)=>a-b);return s[Math.max(0,Math.ceil(s.length*.95)-1)]||0;}
 workerLimit(max){return this.manualWaiting?0:this.samples.length>=5&&this.pageP95()>45000?1:max;}
 async resolveStore(){throw new AppError('BROWSER_UNSUPPORTED','Chế độ script hiện hỗ trợ các sản phẩm đã theo dõi và link sản phẩm trực tiếp.');}
 async discoveryPage(){throw new AppError('BROWSER_UNSUPPORTED','Chưa hỗ trợ tìm sản phẩm cửa hàng bằng script trình duyệt.');}
 async resolveProduct(value){return lazadaUrl(productLink(value).href);}
 async loadSnapshot(product){return this.withSession(async session=>{
  const entry=this.cookiePool?.entries.find(e=>e.session===session),sessionId=String(entry?.id||'primary');
  return session.traffic.run({kind:'BROWSER_NAV',itemId:String(product.lazada_product_id),skuId:null},async event=>{
   while(this.manualWaiting&&!this.closed)await sleep(500);
   if(this.closed)throw new AppError('STOPPED','Ứng dụng đang dừng.');
   session.sessionPolicy?.assertReady();
   const remaining=product.deadlineAt?product.deadlineAt-Date.now():product.scan_interval*1000||20000;
   if(remaining<=0)throw new AppError('SCAN_TIMEOUT','Đã hết chu kỳ trước khi trình duyệt đến lượt.');
   const slot=Array.from({length:session.cfg.maxWorkers},(_,i)=>i+1).find(i=>![...this.children.values()].some(w=>w.slot===i));
   if(!slot)throw new AppError('TRANSIENT','Các worker trình duyệt đang bận.',503);
   const base=session.cfg.browserProfile||(process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'LazadaPriceHunter/browser-scheduler'));
   if(!base)throw new AppError('BROWSER_CONFIG','Cần thư mục riêng cho phiên Chrome.');
   const profile=path.join(base,`session-${sessionId}-worker-${slot}`),revision=session.cookieRevision;
   const seed=this.seeded.get(profile)!==revision;
   const env={...process.env,BROWSER_PROFILE_DIR:profile,HUNTER_BROWSER_COOKIE:seed?session.cookie:''};
   if(session.cfg.browserExecutable)env.BROWSER_EXECUTABLE_PATH=session.cfg.browserExecutable;
   const child=spawn(process.execPath,[script,product.fetch_url||product.normalized_url,'--provided-url','--snapshot'],{env,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
   const state={slot,productId:product.id,waiting:false,hadManualWait:false};this.children.set(child,state);
   try{
    const result=await new Promise((resolve,reject)=>{
     let stdout='',stderr='',finished=false;
     const finish=(error,value)=>{if(finished)return;finished=true;clearTimeout(timer);error?reject(error):resolve(value);};
     const cancel=()=>{if(child.connected)child.send({type:'stop'});else child.kill();};
     const scanTimeout=()=>{cancel();finish(new AppError('SCAN_TIMEOUT','Lượt đọc trang vượt chu kỳ đã cài; không ghi nhận giá cũ.'));};
     let timer=setTimeout(scanTimeout,remaining);
     child.on('message',message=>{
      if(message?.type!=='verification')return;
      state.waiting=message.state==='waiting';state.hadManualWait||=state.waiting;
      clearTimeout(timer);if(!state.waiting)timer=setTimeout(scanTimeout,product.scan_interval*1000||20000);
     });
     child.stdout.on('data',chunk=>{stdout+=chunk.toString();if(Buffer.byteLength(stdout)>session.cfg.maxBytes){cancel();finish(new AppError('SCRIPT_OUTPUT','Đầu ra script vượt giới hạn.'));}});
     // Inspect bounded diagnostics locally; never publish raw stderr or environment values.
     child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-16000);});
     child.once('error',()=>finish(new AppError('SCRIPT_START','Không khởi động được script đọc giá.')));
     child.once('close',code=>{
      try{const lines=stdout.trim().split(/\r?\n/);if(lines.length!==1)throw new Error();const value=JSON.parse(lines[0]);
       if(code!==0||value.ok!==true){event.status=Number.isInteger(value.httpStatus)?value.httpStatus:null;finish(new AppError(['BLOCKED','AUTH_ERROR','TRANSIENT','STOCK_UNCONFIRMED','INCOMPLETE_VARIATIONS','BROWSER_CLOSED'].includes(value.code)?value.code:'SCRIPT_FAILED',String(value.message||'Script không lấy được dữ liệu.').slice(0,250)));return;}
       finish(null,value);
      }catch{
       const error=/SyntaxError:/.test(stderr)?new AppError('SCRIPT_SYNTAX','File check-lazada.js có lỗi cú pháp; script dừng trước khi trả JSON.')
        :/ERR_MODULE_NOT_FOUND|Cannot find package|Cannot find module/.test(stderr)?new AppError('SCRIPT_DEPENDENCY','Script thiếu thư viện hoặc file import. Cần cài lại dependency.')
        :new AppError('SCRIPT_OUTPUT',`Script không trả một dòng JSON hợp lệ (mã thoát ${code??'không xác định'}).`);
       finish(error);
      }
     });
    });
    const snapshot=result.snapshot;
    if(String(snapshot?.productId)!==String(product.lazada_product_id)||!Number.isFinite(snapshot?.observedAt)||snapshot.observedAt<Date.parse(event.at)||snapshot.observedAt>Date.now()+5000||!Array.isArray(snapshot.variations)||!snapshot.variations.length||snapshot.variations.length!==result.variations)throw new AppError('SCRIPT_OUTPUT','Snapshot không khớp sản phẩm hoặc thời điểm quét.');
    const ids=new Set();for(const v of snapshot.variations){
     if(typeof v.id!=='string'||ids.has(v.id)||!Number.isSafeInteger(v.price)||v.price<0||!['IN_STOCK','OUT_OF_STOCK','UNAVAILABLE'].includes(v.stockStatus)||v.available!==(v.stockStatus==='IN_STOCK'))throw new AppError('SCRIPT_OUTPUT','Giá hoặc tồn kho phân loại không hợp lệ.');ids.add(v.id);
    }
    event.status=snapshot.httpStatus;event.bytes=Buffer.byteLength(JSON.stringify(snapshot));
    if(!state.hadManualWait&&Number.isFinite(snapshot.pageElapsedMs)){this.samples.push(snapshot.pageElapsedMs);this.samples=this.samples.slice(-10);}
    this.seeded.set(profile,revision);
    return {variations:snapshot.variations,observedAt:snapshot.observedAt};
   }finally{this.children.delete(child);}
  },session.sessionPolicy,true);
 });}
 async close(){this.closed=true;await Promise.all([...this.children.keys()].map(child=>new Promise(resolve=>{child.once('close',resolve);if(child.connected)child.send({type:'stop'});else child.kill();setTimeout(()=>{child.kill();resolve();},5000).unref();})));}
}
