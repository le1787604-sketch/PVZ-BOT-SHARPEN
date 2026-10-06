import path from 'node:path';
process.loadEnvFile(path.join(process.env.LOCALAPPDATA,'LazadaPriceHunter','.env'));
const target=new URL(process.env.DATABASE_URL);
if(target.hostname!=='127.0.0.1'||target.port!=='5433'||target.pathname!=='/price_hunter')throw new Error('This test only uses the dedicated local application database.');
process.env.DATABASE_TEST_URL=process.env.DATABASE_URL;
await import('../tests/postgres.integration.js');
