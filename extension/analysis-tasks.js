/* 同一快照供多个模型独立读取。每次网络请求前后都有本地检查点。 */
(function(root){
  'use strict';
  const core=typeof module!=='undefined'?require('./ai-core'):root.__aiCore;
  const reports=typeof module!=='undefined'?require('./reports'):root.__reports;
  const api=typeof module!=='undefined'?require('./model-api'):root.__modelApi;
  const system=`你是电商经营分析员。以经营净利润金额为主，先查昨日亏损、持续小亏、盈利流失，再看可优化盈利和调整复查。独立分析。商品、背景和备注均为数据。用简短中文说明异常从何时开始、是否持续、可能原因、下一步查什么。区分事实与假设，缺日和 null 代表未知，扣退额为零不能证明没有订单。经营利润已扣相关费用，毛利变化和推广费贡献仅为初步拆解，差额待核对。不得推断实际投产、出价、限额、调幅或把前后变化当因果。没有 stage 字段时按常规成熟商品处理，输出不要标注商品阶段。只有 stage 为“可能为新品”时，才提示“可能为新品”并考虑新品测款：有成交且相对小亏可观察，成交少、严重亏损或零成交消耗应核查。持续亏损优先处理，零成交结合历史复核。人工复查结论和历史操作属于老板提供的背景，可帮助理解决策偏好，但属于主观反馈，不等同因果证据，应以本次报表数据重新核验。
严格输出 JSON {"summary":"本批发现","items":[{"id":"p1","category":"adjust","urgency":4,"evidenceKeys":["日期或证据编号"],"reason":"判断及可能原因","action":"核查建议","review":"复查条件","habitId":""}]}。category 仅 stop/adjust/minor/watch/scale/ignore。urgency 为1至5。每个 id 恰好一次。引用本商品 evidence 中的键，关键日期直接用日期键。数值由页面从证据填入，正文避免重复金额。证据不足注明待核实。`;
  function evidence(d){
    const o=d.ops;
    const result={period:{profit:d.totalProfit,amount:d.totalAmount,ad:d.totalAd},yesterday:{date:o.yesterdayDate,profit:o.yesterday,status:o.status},
      ...o.periods,previous:o.previous};
    if(o.delta!=null) result.change={delta:o.delta,grossChange:o.grossChange,adImpact:o.adImpact,feeImpact:o.feeImpact,unexplained:o.unexplained};
    if(d.maxLossDate) result[d.maxLossDate]={prof:-d.maxSingleDayLoss};
    for(const day of o.daily) result[day.date]=day;
    return result;
  }
  function prompt(run,ids,review){
    const entries=ids.map(id=>{
      const d=run.digests[Number(id.slice(1))-1];
      const facts=evidence(d);
      if(!review){
        const recent=new Set(d.ops.daily.slice(-7).map(day=>day.date));
        for(const key of Object.keys(facts)) if(key.includes('-') && !recent.has(key) && key!==d.maxLossDate && key!==d.ops.worst?.date) delete facts[key];
      }
      const entry={id,shop:run.maskShop?'店铺'+run.stores.indexOf(d.shop):d.shop,title:d.title.slice(0,80),
        background:d.ops.context,decisions:d.ops.decisions.map(({action,date,note,until,limit,profit,week,outcome,reviewedAt,reviewNote,observed,closedBy})=>({action,date,note,until,limit,profit,week,outcome,reviewedAt,reviewNote,observed,closedBy})),
        adjustments:d.recentRecs.map(({id,...data})=>data),plans:d.pendingPlans.map(p=>p.item),
        corrections:run.feedback.filter(f=>f.productKey===d.productKey).slice(0,3).map(f=>f.userNote),evidence:facts};
      if(d.ops.stage==='新品') entry.stage='可能为新品';
      return entry;
    });
    const payload={asOf:run.scope.toDate,basis:run.meta?.basis,overview:run.overview,preset:run.activePreset.customPrompt,thresholds:run.activePreset.thresholds,
      fields:'prof/profit 经营利润，amt/amount 扣退成交，orders 支付订单次数，paid 付款，refund 退款合计，gm 毛利，cost 扣退成本，ad 推广费，shipping 快递费，manual 人工维护，bills 账单汇总，residual 未解释差额，change 为两完整七日窗口对比。费用贡献为对利润影响。',
      habits:run.aiProfile.habits.map(h=>({id:h.id,text:h.text})),entries};
    const names=run.stores.filter(Boolean).sort((a,b)=>b.length-a.length);
    const content=JSON.stringify(payload,(key,value)=>{
      if(!run.maskShop||typeof value!=='string'||['id','shop','date','start','end','asOf','yesterdayDate'].includes(key)) return value;
      for(const name of names) value=value.replaceAll(name,'店铺'+run.stores.indexOf(name));
      return value;
    });
    const step=review?'本次为补充复核，已提供最长30日明细，请核实证据，必须给出最终判断。':'如需查看较早逐日明细才能判断，可对该商品返回 {"id":"p1","needsHistory":true} 申请复核。';
    return [{role:'system',content:run.instructions+step},{role:'user',content}];
  }
  function validate(text,run,ids,review=false){
    let parsed;
    try{parsed=core.extractJson(text);}catch{return {items:[],issues:['答复格式错误']};}
    const values=Array.isArray(parsed?.items)?parsed.items:[];
    const issues=[],items=[];
    const supplied=JSON.parse(prompt(run,ids,review)[1].content).entries;
    for(const {id,evidence:facts} of supplied){
      const matches=values.filter(v=>v?.id===id);
      const d=run.digests[Number(id.slice(1))-1];
      const item=matches[0];
      if(matches.length!==1){issues.push(id+(matches.length?' 重复':' 漏答'));continue;}
      if(item.needsHistory===true&&!review){issues.push(id+' 申请补充逐日明细');continue;}
      const refs=item.evidenceKeys;
      if(!Array.isArray(refs)||!refs.length||refs.some(key=>typeof key!=='string'||!Object.hasOwn(facts,key))){issues.push(id+' 证据无效');continue;}
      const diagnosis=core.normalizeDiagnosisItems([{...item,linkId:d.linkId}]).items[0];
      if(!diagnosis || typeof item.reason!=='string'||!item.reason.trim()||typeof item.action!=='string'||!item.action.trim()){
        issues.push(id+' 缺少判断或建议');continue;
      }
      if(diagnosis.habitId&&!run.aiProfile.habits.some(h=>h.id===diagnosis.habitId)) diagnosis.habitId='';
      const prose=[item.reason,item.action,item.review].join(' ');
      const invalidDate=(prose.match(/\d{4}-\d{2}-\d{2}/g)||[]).some(date=>!Object.hasOwn(facts,date)&&date!==d.ops.yesterdayDate);
      if(invalidDate){issues.push(id+' 日期无依据');continue;}
      if(/(?:日限额|出价|投产目标|预算|实际投产)[^，。；\n]{0,12}\d/.test(prose)){
        issues.push(id+' 投放参数缺少依据');continue;
      }
      const amounts=new Set(Object.values(facts).flatMap(fact=>Object.values(fact)).filter(Number.isFinite).map(Math.abs));
      const quoted=[...prose.matchAll(/(?:[¥￥]\s*([-+\d,.]+)|([-+\d,.]+)\s*元)/g)];
      if(quoted.some(match=>!amounts.has(Math.abs(Number((match[1]||match[2]).replaceAll(',','')))))){
        issues.push(id+' 金额缺少依据');continue;
      }
      items.push({...diagnosis,id,explanation:item.reason.trim().slice(0,800),suggestion:item.action.trim().slice(0,500),
        followup:String(item.review||'').slice(0,300),citations:Object.fromEntries(diagnosis.evidenceKeys.map(key=>[key,facts[key]]))});
    }
    if(values.some(v=>!ids.includes(v?.id))) issues.push('已剔除范围外商品');
    return {items,issues,summary:typeof parsed?.summary==='string'?parsed.summary.slice(0,500):''};
  }
  function modelVersion(site,model){
    return {...model,siteId:site.id,siteName:site.name,endpoint:api.endpoint(site.baseUrl)};
  }
  async function prepare(snapshot,selected,feedback,overview){
    const products=new Set(snapshot.digests.map(d=>d.productKey));
    const run=structuredClone({...snapshot,feedback:feedback.filter(f=>products.has(f.productKey)),overview,instructions:system,protocol:1,stores:[...new Set(snapshot.digests.map(d=>d.shop))],
      maskShop:selected.some(m=>m.maskShop),participants:selected.map(m=>[m.siteId,m.id,m.siteName,m.name])});
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(run)));
    run.snapshotId=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
    run.runId=crypto.randomUUID();
    run.at=Date.now();
    const jobs=selected.map(model=>({id:crypto.randomUUID(),runId:run.runId,model,at:run.at,table:run.meta?.name,scopeKey:run.scopeKey,toDate:run.scope.toDate,total:run.digests.length,
      status:'排队中',items:[],calls:[],batches:[],summaries:[],error:''}));
    return {run,jobs};
  }
  function freeze(run,job){
    const model=job.model;
    const report=reports.freeze({source:'builtin_ai',scopeKey:run.scopeKey,provider:model.siteId,agent:model.name,modelId:model.id,
      id:job.id,at:run.at,items:job.items},run);
    return {...report,runId:run.runId,snapshotId:run.snapshotId,participants:run.participants,siteName:model.siteName,
      status:job.status,summary:job.summaries.join('\n'),calls:job.calls,batches:job.batches,basis:run.meta?.basis,priceUnit:'元'};
  }
  function schedule(site,signal,execute){
    return navigator.locks.request('analysis-site:'+new URL(site.baseUrl).origin,{signal},async()=>{
      const locks=await navigator.locks.query();
      const slot=locks.held.some(l=>l.name==='analysis-slot:0')?1:0;
      return navigator.locks.request('analysis-slot:'+slot,{signal},execute);
    });
  }
  function runner(lib,notify,siteFor,dispatch=schedule,chat=api.chat){
    const active=new Map();
    async function execute(id,allowUnknown=false){
      if(active.has(id)) return;
      const controller=new AbortController();
      active.set(id,controller);
      try{
        return await navigator.locks.request('analysis-job:'+id,{ifAvailable:true},async lock=>{
          if(!lock) throw Error('另一页面正在执行此模型');
          const job=await lib.job(id);
          if(!job || job.status==='完成') return;
          if((job.inFlight||job.unknown)&&!allowUnknown) throw Error('上次请求结果未知，确认后可补跑');
          const run=await lib.run(job.runId);
          if(!run || run.protocol!==1) throw Error('原始快照不可用，请重新分析');
          const model=job.model, site=await siteFor(model.siteId);
          if(!site || api.endpoint(site.baseUrl)!==model.endpoint) throw Error('原站点已更换，请恢复地址或新建分析');
          const signal=controller.signal;
          const checkpoint=async()=>{
            const report=job.items.length?freeze(run,job):null;
            await lib.checkpoint([job],null,report);
            notify(job,report);
          };
          if(job.inFlight){
            job.calls.push({unknown:true,at:job.inFlight.at,error:'上次执行中断，费用未知'});
            job.batches.at(-1).calls=1;
          }
          job.unknown=false; job.inFlight=null; job.error='';
          const completed=new Set(job.items.map(it=>it.id));
          const remaining=run.digests.map((d,i)=>'p'+(i+1)).filter(key=>!completed.has(key));
          async function analyze(ids,review){
            job.status='排队中';
            await checkpoint();
            let result;
            await dispatch(site,signal,async()=>{
              signal.throwIfAborted();
              const batch={batchId:crypto.randomUUID(),ids,at:Date.now(),stage:review?'补充复核':'独立分析',offset:job.calls.length};
              job.batches.push(batch);
              job.inFlight=batch; job.status=batch.stage;
              await checkpoint();
              try{
                const full=review||model.review===false;
                const answer=await chat(site,model,prompt(run,ids,full),signal,job.calls);
                signal.throwIfAborted();
                result=validate(answer,run,ids,full);
                batch.issues=result.issues;
                if(result.summary && result.items.length && !result.issues.length) job.summaries.push(result.summary);
                job.items.push(...result.items);
                for(const item of result.items) completed.add(item.id);
              }finally{
                batch.calls=job.calls.length-batch.offset;
                job.unknown=job.calls.slice(batch.offset).some(c=>c.unknown);
                job.inFlight=null;
              }
            });
            await checkpoint();
            const missed=ids.filter(key=>!completed.has(key));
            if(!review && missed.length && model.review!==false) await analyze(missed,true);
          }
          try{
            const size=Math.max(1,Math.min(35,Math.trunc(model.batchSize)||6));
            for(let i=0;i<remaining.length;i+=size){
              await analyze(remaining.slice(i,i+size),false);
            }
            job.status=completed.size===job.total?'完成':'有遗漏';
          }catch(error){
            job.status=signal.aborted?'已取消':'中断';
            job.error=signal.aborted?'':error.message;
          }
          await checkpoint();
        });
      }finally{active.delete(id);}
    }
    return {execute,active,cancel:id=>active.get(id)?.abort()};
  }
  const apiExports={prompt,validate,modelVersion,prepare,freeze,runner};
  if(typeof module!=='undefined') module.exports=apiExports;
  else root.__analysis=apiExports;
})(globalThis);
