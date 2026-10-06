import { Database } from '../packages/database/index.js';
import { config } from '../packages/shared/index.js';
const cfg=config();if(!cfg.databaseUrl)throw new Error('DATABASE_URL required');const db=Database.open(cfg);try{await db.migrate();console.log('Database schema ready.');}finally{await db.close();}
