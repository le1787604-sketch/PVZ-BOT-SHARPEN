import { HttpSession,LazadaAdapter,decryptCookie } from '../packages/lazada/index.js';
import { config,lazadaUrl } from '../packages/shared/index.js';
const target=lazadaUrl(process.argv[2]);
if(process.argv.includes('--provided-url')){const original=new URL(process.argv[2]);original.hostname='www.lazada.vn';original.hash='';target.url=original.href;}
const session=new HttpSession(config(),decryptCookie(process.env.LAZADA_COOKIE_ENCRYPTED,process.env.ENCRYPTION_KEY));
try {
 let count=0;for await(const variation of new LazadaAdapter(session).scan({normalized_url:target.url,fetch_url:target.fetchUrl,name:'Sản phẩm kiểm tra'})){count++;}
 console.log(JSON.stringify({ok:true,variations:count,stored:false}));
} catch(error) { console.log(JSON.stringify({ok:false,code:error.code||error.name,message:error.code?error.message:'Không kết nối được Lazada.',stored:false}));process.exitCode=2; }
finally {await session.close();}
