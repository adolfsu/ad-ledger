const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../extension/ai-core');
const tasks=require('../extension/analysis-tasks');
const api=require('../extension/model-api');
const reports=require('../extension/reports');
const ops=require('../extension/operations');
const site={id:'a',name:'测试站',baseUrl:'http://localhost:1234'};
const model=tasks.modelVersion(site,{id:'m1',name:'model',maskShop:true,batchSize:2,timeout:30});
async function fixture(){
  const rows=Array.from({length:36},(_,i)=>({店铺名称:'店'+i,店铺款式编码:'abc',日期:'2026-12-14','利润-经营利润':-i,'利润-其中：推广费':10,'商品销售数据-商品销售金额(扣退)':30}));
  const data=core.buildLinkDigests(rows,[],[],{today:'2026-12-15'});
  const profile=core.defaultProfile();
  const selected=[model,{...model,siteId:'b',id:'m2'}];
  return tasks.prepare({...data,scopeKey:'original',activePreset:profile.presets[0],aiProfile:profile},selected,[],{});
}
const result=id=>({id,category:'adjust',reason:'当日亏损',action:'核查费用',review:'次日观察',evidenceKeys:['2026-12-14']});

test('同一编号的36个店铺逐项匹配，比较两个站点及报告历史',async()=>{
  const {run,jobs}=await fixture();
  const ids=run.digests.map((d,i)=>'p'+(i+1));
  const {items}=tasks.validate(JSON.stringify({items:ids.map(result)}),run,ids);
  assert.equal(items.length,36);
  const frozen=jobs.map(job=>tasks.freeze(run,{...job,items}));
  const products=reports.compareProducts(frozen);
  assert.equal(products.length,36);
  assert.ok(products.every(p=>p.votes.size===2));
  assert.equal(frozen[0].items[0].explanation,'当日亏损');
  assert.equal(frozen[0].items[0].citations['2026-12-14'].prof,-35);
  assert.ok(!JSON.stringify(frozen).includes('apiKey'));
});
test('拒绝重复、越界、漏答、证据和日期错误',async()=>{
  const {run}=await fixture();
  const answer=[result('p1'),result('p1'),{...result('p2'),evidenceKeys:['无效']},{...result('p3'),reason:'2025-01-01异常'},result('p5')];
  const {items,issues}=tasks.validate(JSON.stringify({items:answer}),run,['p1','p2','p3','p4']);
  assert.equal(items.length,0);assert.equal(issues.length,5);
});
test('任务中断后只查询未完成商品，费用未知需确认',async t=>{
  const {run,jobs}=await fixture();
  run.digests=run.digests.slice(0,4);
  let job={...jobs[0],total:4}, saved;
  const lib={job:async()=>structuredClone(job),run:async()=>run,checkpoint:async([value],_,report)=>{job=structuredClone(value);saved=report;}};
  const calls=[];
  const chat=async(s,m,messages,signal,log)=>{
    const ids=JSON.parse(messages[1].content).entries.map(d=>d.id);
    calls.push(ids);
    if(calls.length===2){log.push({unknown:true});throw Error('网络中断');}
    log.push({http:200});return JSON.stringify({items:ids.map(result)});
  };
  if(!navigator.locks){Object.defineProperty(navigator,'locks',{value:{request:(name,opts,fn)=>fn(true)},configurable:true});t.after(()=>delete navigator.locks);}
  const runner=tasks.runner(lib,()=>{},()=>site,(s,signal,fn)=>fn(),chat);
  await runner.execute(job.id);
  assert.equal(saved.count,2);assert.equal(job.status,'中断');
  await assert.rejects(runner.execute(job.id),/未知/);
  await runner.execute(job.id,true);
  assert.equal(saved.count,4);assert.equal(saved.scopeKey,'original');
  assert.deepEqual(calls,[['p1','p2'],['p3','p4'],['p3','p4']]);
  await runner.execute(job.id);assert.equal(calls.length,3);
});
test('模拟限流、JSON 不兼容、实际模型、用量和截断',async t=>{
  const responses=[new Response('rate limit',{status:429,headers:{'Retry-After':'0'}}),new Response('response_format unsupported',{status:400}),
    Response.json({model:'actual',usage:{prompt_tokens:10,completion_tokens:20},choices:[{finish_reason:'stop',message:{content:'ok'}}]}),
    Response.json({choices:[{finish_reason:'length',message:{content:'{}'}}]})];
  t.mock.method(globalThis,'fetch',async()=>responses.shift());
  const log=[], signal=new AbortController().signal;
  const text=await api.chat(site,{...model,inputPrice:10,outputPrice:20},[],signal,log);
  assert.equal(text,'ok');assert.equal(log.length,3);assert.equal(log[2].returned,'actual');assert.equal(log[2].cost,0.0005);
  await assert.rejects(api.chat(site,model,[],signal,log),/未完整/);
});
test('观察期内新增大额亏损提前复查，人工设定日期到期',()=>{
  const d={店铺名称:'A',店铺款式编码:'X',日期:'2026-12-14','利润-经营利润':-50,'利润-其中：推广费':50,'商品销售数据-商品销售金额(扣退)':0};
  const watch={action:'继续观察',until:'2026-12-18',profit:-5,limit:30};
  const opts={today:'2026-12-15',memory:{[ops.rowKey(d)]:{decisions:[watch]}}};
  const inspect=()=>core.buildLinkDigests([d],[],[],opts).digests[0].ops.review;
  assert.equal(inspect(),'提前复查');watch.profit=-45;assert.equal(inspect(),'继续观察');watch.until=opts.today;assert.equal(inspect(),'到期复查');
});
