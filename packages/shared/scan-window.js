// Vietnam and the user's Asia/Bangkok timezone are both UTC+07, without DST.
export function scanWindow(now=Date.now()){
 const local=new Date(now+7*3600000),minute=local.getUTCHours()*60+local.getUTCMinutes();
 const active=minute>=30&&minute<390;
 const end=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate(),6,30)-7*3600000;
 return {active,start:'00:30',end:'06:30',timezone:'Asia/Bangkok',intervalSeconds:3600,endAt:active?end:null};
}
export function nextScanAt(start,interval,now=Date.now()){
 const window=scanWindow(now),cycle=(window.active?Math.max(3600,Number(interval)):Number(interval))*1000;
 const next=start+(Math.floor(Math.max(0,now-start)/cycle)+1)*cycle;
 return window.active?Math.min(next,window.endAt):next;
}
