// Recover this application's interrupted first installation without deleting its database.
import { readFile,writeFile,access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
const runtime=path.join(process.env.LOCALAPPDATA,'LazadaPriceHunter'),data=path.join(runtime,'data'),bin=path.join(runtime,'pgsql','bin');
const exists=async file=>access(file).then(()=>true,()=>false);
const envFile=path.join(runtime,'.env');
if(await exists(envFile))throw new Error('Configuration already exists; it was preserved.');
if(await exists(path.join(data,'postmaster.pid')))throw new Error('Stop the application database before recovery.');
if((await readFile(path.join(data,'PG_VERSION'),'utf8')).trim()!=='17')throw new Error('Unexpected database version.');
const secret=()=>randomBytes(32).toString('hex'),password=secret(),admin=secret(),key=secret();
try{
 execFileSync(path.join(bin,'postgres.exe'),['--single','-D',data,'postgres'],{input:`ALTER ROLE price_hunter WITH PASSWORD '${password}';\n`,stdio:['pipe','ignore','pipe'],windowsHide:true,timeout:30000});
}catch{throw new Error('Database recovery failed; existing data was preserved.');}
let template=await readFile('.env.example','utf8');
for(const [k,v] of Object.entries({DATABASE_URL:`postgresql://price_hunter:${password}@127.0.0.1:5433/price_hunter`,DATABASE_SSL:'false',ADMIN_TOKEN:admin,ENCRYPTION_KEY:key}))template=template.replace(new RegExp(`^${k}=.*$`,'m'),`${k}=${v}`);
template+='\nHOST=127.0.0.1\n';await writeFile(envFile,template,{flag:'wx'});
await writeFile(path.join(runtime,'LOGIN.txt'),`Mã đăng nhập Lazada Price Hunter trên máy này:\n\n${admin}\n`,{flag:'wx'});
try{
 execFileSync(path.join(bin,'pg_ctl.exe'),['-D',data,'-l',path.join(runtime,'postgres.log'),'-w','start'],{stdio:'ignore',windowsHide:true,timeout:30000});
 execFileSync(path.join(bin,'createdb.exe'),['-h','127.0.0.1','-p','5433','-U','price_hunter','price_hunter'],{env:{...process.env,PGPASSWORD:password},stdio:'ignore',windowsHide:true,timeout:30000});
}catch{throw new Error('Local configuration saved; database startup needs repair.');}
console.log('Local PostgreSQL and private configuration are ready. Existing database files were preserved.');
