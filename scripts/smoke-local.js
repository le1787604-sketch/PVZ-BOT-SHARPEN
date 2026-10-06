import path from 'node:path';
process.loadEnvFile(path.join(process.env.LOCALAPPDATA,'LazadaPriceHunter','.env'));
const base='http://127.0.0.1:3000';
const readiness=await fetch(base+'/readyz',{redirect:'error'});if(!readiness.ok)throw new Error('Application not ready');
const login=await fetch(base+'/api/login',{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify({token:process.env.ADMIN_TOKEN})});if(!login.ok)throw new Error('Local authentication failed');
const cookie=login.headers.get('set-cookie').split(';')[0];
const response=await fetch(base+'/api/status',{redirect:'error',headers:{cookie}});if(!response.ok)throw new Error('Dashboard status failed');
const status=await response.json();
console.log(JSON.stringify({ready:true,authenticated:true,products:Number(status.products),workers:status.concurrency,memoryMb:status.memoryMb,telegramConfigured:status.telegramConfigured,lazadaCookieConfigured:status.cookieConfigured}));
