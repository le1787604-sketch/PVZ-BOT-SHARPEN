import { AppError,sleep } from '../shared/index.js';
import { scanWindow } from '../shared/scan-window.js';

// One shared request lane covers product pages, price data, discovery and retries.
export class LazadaTraffic {
 constructor(cfg){this.cfg=cfg;this.tail=Promise.resolve();this.waiting=0;this.active=0;this.nextStart=0;this.cooldownUntil=0;this.blocked=null;this.closed=false;this.failures=0;this.sequence=0;this.starts=[];this.recent=[];this.window=[];this.onEvent=null;this.onPolicy=null;this.loggingError=false;this.circuit='CLOSED';this.probeAt=0;this.probeAttempts=0;this.probeActive=false;this.verifyRequired=false;this.metrics={total:0,success:0,challenges:0,http429:0,http5xx:0,networkErrors:0,authErrors:0};}
 assertOpen(probe=false){if(this.closed)throw new AppError('STOPPED','Ứng dụng đang dừng.');if(scanWindow().active)throw new AppError('NIGHT_PAUSED','Đang nghỉ săn giá từ 00:30 đến 06:30. Công việc sẽ tiếp tục sau 06:30.');if(this.blocked&&!(probe&&this.circuit==='HALF_OPEN'&&!this.probeActive))throw new AppError(this.blocked,'Lazada đang tạm dừng để xác minh.');}
 requestLimit(){return this.cfg.lazadaRequestsPerMinute??12;}
 requestGap(){return Math.max(this.cfg.lazadaGap??5000,Math.ceil(60000/this.requestLimit()));}
 budgetUntil(now=Date.now()){
  this.starts=this.starts.filter(t=>now-t<60000);
  return this.starts.length>=this.requestLimit()?this.starts[this.starts.length-this.requestLimit()]+60000:0;
 }
 restoreStarts(events){
  const now=Date.now();this.starts=events.map(e=>Date.parse(e.at)).filter(t=>Number.isFinite(t)&&now-t<60000).sort((a,b)=>a-b);
  this.nextStart=Math.max(now+this.requestGap(),(this.starts.at(-1)??0)+this.requestGap());
 }
 async waitTurn(probe=false){for(;;){this.assertOpen(probe);const remaining=Math.max(this.nextStart,this.cooldownUntil,this.budgetUntil())-Date.now();if(remaining<=0)return;await sleep(Math.min(remaining,500));}}
 async persist(){if(this.onPolicy)await this.onPolicy({blocked:this.blocked,cooldownUntil:this.cooldownUntil,circuit:this.circuit,probeAt:this.probeAt,probeAttempts:this.probeAttempts,verifyRequired:this.verifyRequired});}
 async block(code='BLOCKED'){this.blocked=code;this.circuit='OPEN';this.verifyRequired=true;if(!this.probeAt||this.probeAt<=Date.now())this.probeAt=Date.now()+Math.min(3600000,(this.cfg.lazadaCircuitCooldown??900000)*2**this.probeAttempts);await this.persist();}
 canProbe(){return !scanWindow().active&&!this.closed&&this.blocked==='BLOCKED'&&this.circuit==='OPEN'&&!this.verifyRequired&&Date.now()>=this.probeAt&&!this.active&&!this.waiting;}
 async beginProbe(){if(!this.canProbe())return false;this.circuit='HALF_OPEN';this.probeAttempts++;try{await this.persist();return true;}catch(error){this.circuit='OPEN';this.probeAttempts--;throw error;}}
 async finishProbe(ok){if(ok){await this.resume();return;}this.circuit='OPEN';this.probeAt=0;await this.block(this.blocked||'BLOCKED');}
 async resume(){this.blocked=null;this.circuit='CLOSED';this.probeAt=0;this.probeAttempts=0;this.probeActive=false;this.verifyRequired=false;this.failures=0;this.cooldownUntil=0;this.nextStart=Math.max(this.nextStart,Date.now()+this.requestGap());await this.persist();}
 async run(meta,fn,sessionPolicy=null,overlap=false){
  const probe=meta.probe===true;this.assertOpen(probe);if(this.waiting>=100)throw new AppError('TRANSIENT','Hàng đợi lấy giá đang đầy, hãy chờ lượt sau.',503);
  const previous=this.tail;let release;this.tail=new Promise(resolve=>{release=resolve;});this.waiting++;let released=false;const releaseOnce=()=>{if(!released){released=true;release();}};
  let event;
  try{
   await previous;await this.waitTurn(probe);sessionPolicy?.assertReady();this.waiting--;this.active++;if(probe)this.probeActive=true;
   const now=Date.now();this.nextStart=now+this.requestGap();this.starts=this.starts.filter(t=>now-t<60000);this.starts.push(now);
   event={sequence:++this.sequence,at:new Date(now).toISOString(),...meta,status:null,bytes:0,outcome:'SUCCESS',latencyMs:0};
   // Browser scripts may read pages concurrently, but their starts share this budget.
   if(overlap&&!probe)releaseOnce();
   try{const result=await fn(event);this.failures=0;return result;}
   catch(error){
    // Only failures after an actual upstream response belong to this cookie.
    error.upstreamResponse=event.status!==null;
    event.outcome=error.code||'NETWORK_ERROR';
    if(['AUTH_ERROR','BLOCKED'].includes(error.code)){
     const anotherReady=sessionPolicy?await sessionPolicy.onChallenge(error):false;
     if(anotherReady)error.sessionLimited=true;else await this.block(error.code);
    }
    else if(error.code==='TRANSIENT'||['TimeoutError','AbortError'].includes(error.name)||error instanceof TypeError){
     this.failures++;const backoff=Math.min(this.cfg.lazadaBackoffMax??300000,(this.cfg.lazadaBackoffBase??5000)*2**Math.min(this.failures-1,10));
     this.cooldownUntil=Math.max(this.cooldownUntil,Date.now()+backoff,Number(error.retryAt)||0);await this.persist();
    }
    throw error;
   }finally{
    event.latencyMs=Date.now()-now;delete event.probe;this.record(event);this.recent.unshift(event);this.recent.length=Math.min(this.recent.length,30);
    if(this.onEvent)try{await this.onEvent(event);this.loggingError=false;}catch{this.loggingError=true;}
   }
  }finally{if(!event)this.waiting--;else this.active--;if(probe)this.probeActive=false;releaseOnce();}
 }
 record(e){this.metrics.total++;if(['SUCCESS','REDIRECT'].includes(e.outcome))this.metrics.success++;if(e.outcome==='BLOCKED')this.metrics.challenges++;if(e.outcome==='AUTH_ERROR')this.metrics.authErrors++;if(e.status===429)this.metrics.http429++;if(e.status>=500)this.metrics.http5xx++;if(e.outcome==='NETWORK_ERROR')this.metrics.networkErrors++;this.window.push(e);this.window=this.window.filter(v=>Date.now()-Date.parse(v.at)<300000).slice(-1000);}
 status(){const now=Date.now(),window=this.window.filter(e=>now-Date.parse(e.at)<300000),latencies=window.map(e=>e.latencyMs).sort((a,b)=>a-b),failed=window.filter(e=>!['SUCCESS','REDIRECT','TOKEN_REFRESH'].includes(e.outcome)).length;return {active:this.active,waiting:this.waiting,requestsLastMinute:this.starts.filter(t=>now-t<60000).length,gapMs:this.requestGap(),maxRequestsPerMinute:this.requestLimit(),rateLimitUntil:this.budgetUntil(now)>now?this.budgetUntil(now):null,cooldownUntil:this.cooldownUntil>now?this.cooldownUntil:null,blocked:this.blocked,circuitState:this.circuit,probeAt:this.blocked&&!this.verifyRequired?this.probeAt:null,probeAttempts:this.probeAttempts,verifyRequired:this.verifyRequired,loggingError:this.loggingError,recent:this.recent,metrics:{...this.metrics,windowRequests:window.length,avgLatencyMs:latencies.reduce((a,b)=>a+b,0)/Math.max(1,latencies.length),p95LatencyMs:latencies[Math.max(0,Math.ceil(latencies.length*.95)-1)]||0,errorRate:failed/Math.max(1,window.length),challengeRate:window.filter(e=>e.outcome==='BLOCKED').length/Math.max(1,window.length),utilization:Math.min(1,latencies.reduce((a,b)=>a+b,0)/300000)}};}
 close(){this.closed=true;}
}
