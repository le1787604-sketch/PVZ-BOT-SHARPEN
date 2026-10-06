import path from 'node:path';
import { Database } from '../packages/database/index.js';
import { config } from '../packages/shared/index.js';
import { decryptCookie } from '../packages/lazada/index.js';
import { TelegramService } from '../packages/telegram/index.js';
process.loadEnvFile(path.join(process.env.LOCALAPPDATA,'LazadaPriceHunter','.env'));
const db=Database.open(config());
try {
 const row=await db.one("SELECT value FROM settings WHERE key='telegram_pairing'");
 if(!row){console.log(JSON.stringify({pairingExists:false,connected:Boolean(await db.one("SELECT key FROM settings WHERE key='telegram_config'"))}));}
 else {
  const pending=JSON.parse(decryptCookie(row.value,process.env.ENCRYPTION_KEY));
  const telegram=new TelegramService({...config(),telegramToken:pending.token});
  const webhook=await telegram.call('getWebhookInfo');
  let updates=[],error=null;if(!webhook.url){try{updates=await telegram.call('getUpdates',{limit:100,timeout:0});}catch(e){error=e.code||'TELEGRAM_ERROR';}}
  console.log(JSON.stringify({pairingExists:true,expired:Date.now()>pending.expires,webhookActive:Boolean(webhook.url),updateCount:updates.length,error,starts:updates.filter(u=>u.message?.text?.trim().startsWith('/start')).map(u=>({private:u.message.chat?.type==='private',matches:u.message.text.trim()===`/start ${pending.code}`,hasPayload:u.message.text.trim().split(/\s+/).length>1,afterPairing:u.message.date*1000>pending.expires-10*60000}))}));
 }
}finally{await db.close();}
