import { readdir,access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
async function walk(dir){for(const file of await readdir(dir,{withFileTypes:true})){const name=dir+'/'+file.name;if(file.isDirectory())await walk(name);else if(name.endsWith('.js')){const r=spawnSync(process.execPath,['--check',name],{stdio:'inherit'});if(r.status!==0)process.exit(1);}}}
await walk('apps');await walk('packages');await access('apps/web/index.html');await access('packages/database/schema.sql');console.log('Build verified: API modules and static dashboard ready.');
