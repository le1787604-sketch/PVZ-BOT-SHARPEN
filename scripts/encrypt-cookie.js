import { encryptCookie } from '../packages/lazada/index.js';
import { randomBytes } from 'node:crypto';
if(process.argv.includes('--generate-key')){console.log(randomBytes(32).toString('hex'));process.exit(0);}
let value='';for await(const chunk of process.stdin)value+=chunk;if(value.length>12000)throw new Error('Cookie too large');
console.log(encryptCookie(value.trim(),process.env.ENCRYPTION_KEY));
