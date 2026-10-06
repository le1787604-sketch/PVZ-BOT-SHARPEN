import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpSession,LazadaAdapter } from '../packages/lazada/index.js';
import { config } from '../packages/shared/index.js';
const page='https://www.lazada.vn/products/keyboard-i123-s10.html';
const fields={product:{title:'Keyboard'},skuBase:{props:[{pid:'1',values:[{vid:'2',name:'Black'}]}],skus:[{skuId:'10',propPath:'1:2'}]},skuInfos:{'10':{price:{salePrice:{value:1989000},coupon:{priceNumber:1000000}},stock:5}}};
test('scan fetches omitted prices via detail API and uses the lower displayed coupon price',async()=>{
 let calls=0;const session=new HttpSession(config({}),'_m_h5_tk=test_999',async(url,options)=>{
  calls++;if(calls===1)return new Response(JSON.stringify({fields:{...fields,skuInfos:{'10':{stock:5}}}}));
  assert.equal(new URL(url).hostname,'acs-m.lazada.vn');assert.equal(options.method,'POST');assert.ok(options.headers.cookie.includes('_m_h5_tk=test_999'));
  return new Response(JSON.stringify({ret:['SUCCESS::ok'],data:{module:{fields}}}));
 });try{const values=[];for await(const v of new LazadaAdapter(session).scan({fetch_url:page}))values.push(v);assert.equal(calls,2);assert.equal(values[0].price,1000000);assert.equal(values[0].basePrice,1989000);assert.equal(values[0].priceKind,'coupon');assert.equal(values[0].name,'Black');}finally{await session.close();}
});
test('expired API token is refreshed once, validation challenges stop immediately',async()=>{
 let calls=0;const session=new HttpSession(config({}),'',async()=>{calls++;return calls===1?new Response(JSON.stringify({ret:['FAIL_SYS_TOKEN_EMPTY::expired']}),{headers:{'set-cookie':'_m_h5_tk=fresh_999; Path=/'}}):new Response(JSON.stringify({ret:['SUCCESS::ok'],data:{module:JSON.stringify({fields})}}));});
 try{assert.equal((await session.detail(page)).product.title,'Keyboard');assert.equal(calls,2);}finally{await session.close();}
 calls=0;const blocked=new HttpSession(config({}),'',async()=>{calls++;return new Response(JSON.stringify({ret:['FAIL_SYS_USER_VALIDATE::challenge']}));});
 try{await assert.rejects(blocked.detail(page),e=>e.code==='BLOCKED');assert.equal(calls,1);}finally{await blocked.close();}
});
test('detail endpoint rejects outside product hosts and bounds response size',async()=>{
 const session=new HttpSession({...config({}),maxBytes:20},'',async()=>new Response('x'.repeat(21)));
 try{await assert.rejects(session.detail('https://evil.example/p'),e=>e.code==='INVALID_URL');await assert.rejects(session.detail(page),e=>e.code==='RESPONSE_TOO_LARGE');}finally{await session.close();}
});
test('detail fallback rejects mismatched SKU lists',async()=>{
 const adapter=new LazadaAdapter({get:async()=>JSON.stringify({fields:{...fields,skuInfos:{'10':{stock:5}}}}),detail:async()=>({...fields,skuBase:{...fields.skuBase,skus:[{skuId:'20'}]}})});
 await assert.rejects(async()=>{for await(const value of adapter.scan({fetch_url:page}))void value;},e=>e.code==='INCOMPLETE_VARIATIONS');
});
