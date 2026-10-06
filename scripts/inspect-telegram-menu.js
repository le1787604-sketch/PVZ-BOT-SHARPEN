import { Database } from '../packages/database/index.js';
import { config } from '../packages/shared/index.js';
import { decryptCookie } from '../packages/lazada/index.js';
import { TelegramService } from '../packages/telegram/index.js';
import { createHash } from 'node:crypto';
const db=Database.open(config());
try{const row=await db.one("SELECT value FROM settings WHERE key='telegram_config'");if(!row)throw new Error('NotConfigured');const saved=JSON.parse(decryptCookie(row.value,process.env.ENCRYPTION_KEY));const cfg={...config(),telegramToken:saved.token,chatId:saved.chatId},service=new TelegramService(cfg),key=createHash('sha256').update(saved.token+':'+saved.chatId).digest('hex').slice(0,20);
 const [bot,chat,commands,menu]=await Promise.all([service.identity(),service.call('getChat',{chat_id:saved.chatId}),service.call('getMyCommands',{scope:{type:'chat',chat_id:saved.chatId}}),service.call('getChatMenuButton',{chat_id:saved.chatId})]);
 const sharedCommands=await service.call('getMyCommands',{scope:{type:'all_private_chats'}}),defaultMenu=await service.call('getChatMenuButton',{});
 const installed=await db.one('SELECT value FROM settings WHERE key=$1',['telegram_menu_'+key]);console.log(JSON.stringify({username:bot.username,chatType:chat.type,commands,sharedCommands,menu,defaultMenu,installed:Boolean(installed),subscribers:Number((await db.one('SELECT count(*) FROM telegram_subscribers WHERE active')).count),draftCount:Number((await db.one('SELECT count(*) FROM products WHERE telegram_draft')).count)}));
}catch(e){console.log(JSON.stringify({error:e.code||e.name}));process.exitCode=1;}finally{await db.close();}
