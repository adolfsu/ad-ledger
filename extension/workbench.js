/* 复用看板抽屉、计划表单和历史报告。经营记忆及模型配置仅保存在本机。 */
'use strict';
window.createWorkbench=function({board,state,reportView,modal,render,esc,fmtMoney,toast,permission,preset,scopeKey,providers}){
  const ops=window.__ops, core=window.__aiCore, analysis=window.__analysis, lib=window.__reportLibrary;
  const configKey='ops-models-v1', memoryKey='ops-memory-v1';
  const local=chrome.storage.local;
  const channel=new BroadcastChannel('ops-job-changes');
  let config, memory={}, jobs=[], filter='全部', selection=new Set(), source, rows=[], inspected, starting=false, jobTab='all';
  const openRuns=new Map(), openLogs=new Set();
  const get=async key=>(await local.get(key))[key];
  const failure=error=>toast(error.message||String(error),'err');
  const money=value=>value==null?'—':fmtMoney(value);
  const selectedModels=()=>config.sites.flatMap(site=>site.models.filter(m=>m.enabled).map(m=>analysis.modelVersion(site,m)));
  const runner=analysis.runner(lib,(job,report)=>{
    jobs=jobs.map(j=>j.id===job.id?job:j);
    if(report) reportView.updated(report);
    channel.postMessage(job.id);
    updateJobs();
  },async id=>(await get(configKey))?.sites.find(s=>s.id===id));
  const option=(key,label,chosen)=>`<option value="${esc(key)}" ${chosen===key?'selected':''}>${esc(label)}</option>`;
  const button=(act,label,key='',style='')=>`<button type="button" class="btn ${style}" data-ops="${act}" data-key="${esc(key)}">${esc(label)}</button>`;
  function form(id,title,width=690){
    const dialog=modal(id,title,width);
    dialog.querySelector('.aim-title').textContent=title;
    dialog.classList.add('show');
    return {dialog,body:dialog.querySelector('.mbody'),foot:dialog.querySelector('.mfoot')};
  }
  function field(label,key,value='',type='text',attrs=''){
    return `<label class="fld">${label}<input data-field="${key}" type="${type}" ${attrs} value="${esc(value??'')}"></label>`;
  }
  async function init(){
    await navigator.locks.request(configKey,async()=>{
      config=await get(configKey);
      if(config) return;
      const old=await get('adledger_ai_cfg_v1');
      config={sites:[],groups:[]};
      if(old?.baseUrl&&old.model){
        config.sites.push({id:crypto.randomUUID(),name:providers.find(p=>p.id===old.provider)?.name||'原接口',baseUrl:old.baseUrl,apiKey:old.apiKey||'',
          models:[{id:crypto.randomUUID(),name:old.model,enabled:true,batchSize:old.batchSize||6,temperature:old.temperature??0.2,timeout:old.timeoutSec||90,maskShop:!!old.maskShop}]});
      }
      await local.set({[configKey]:config});
    });
    memory=await get(memoryKey)||{};
    jobs=await lib.jobs();
    channel.onmessage=async()=>{jobs=await lib.jobs();updateJobs();};
    chrome.storage.onChanged.addListener((changes,area)=>{
      if(area!=='local') return;
      if(changes[configKey]) config=changes[configKey].newValue||{sites:[],groups:[]};
      if(changes[memoryKey]){memory=changes[memoryKey].newValue||{};inspected=null;render();}
    });
    document.addEventListener('click',event=>{
      const target=event.target.closest('[data-ops],[data-judge]');
      if(target){
        if(target.closest('summary')) event.preventDefault();
        action(target).catch(failure);
        return;
      }
      /* 记住用户手动展开/折叠的任务卡片和执行记录，刷新列表后保持 */
      const head=event.target.closest('.jb-run>summary');
      if(head) openRuns.set(head.parentElement.dataset.jbRun,!head.parentElement.open);
      const logHead=event.target.closest('.jb-log>summary');
      if(logHead){const id=logHead.parentElement.dataset.jbLog; if(logHead.parentElement.open) openLogs.delete(id); else openLogs.add(id);}
    });
    document.addEventListener('change',event=>{
      const box=event.target.closest('[data-pick]');
      if(!box) return;
      if(box.checked) selection.add(box.dataset.pick); else selection.delete(box.dataset.pick);
      const count=document.getElementById('opsCount');
      if(count) count.textContent=selection.size;
    });
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape') document.querySelectorAll('.rmodal[id^="ops"]').forEach(m=>m.classList.remove('show'));
    });
  }
  function reasons(d){
    const o=d.ops, labels=[];
    if(o.yesterday<0) labels.push('昨日亏损');
    if(o.persistent || d.hitFlags.includes('consec_loss')) labels.push('持续亏损');
    if(o.delta<0) labels.push('利润减少');
    if(o.due||d.afterAdjustmentWorse) labels.push('待复查');
    if(d.totalProfit>0) labels.push('盈利优化');
    if(d.incomplete || o.yesterday===null) labels.push('缺数据');
    return labels;
  }
  function priority(d){
    if(d.ops.due||d.afterAdjustmentWorse) return 0;
    if(d.ops.watch) return 6;
    if(d.ops.yesterday<0) return 1;
    if(d.ops.persistent || d.totalProfit<0) return 2;
    if(d.ops.delta<0) return 3;
    return 4;
  }
  const focus=d=>priority(d)<=3||(!d.ops.watch&&d.hitFlags.includes('good_profit_stable'));
  function refresh(){
    const raw=board.getRows(), key=JSON.stringify([state.revision,scopeKey(),ops.today()]);
    if(inspected===key && raw===source) return;
    if(source!==raw){source=raw; selection.clear(); filter='全部';}
    inspected=key;
    const data=core.buildLinkDigests(raw,board.getRecords(),board.getPlans(),{
      days:state.daysOverride??preset().days,shops:state.shops,preset:preset(),daily:true,memory,
      adjustmentDays:board.getWinDays(),verdictFn:r=>board.verdict(r,board.effect(r))});
    rows=data.digests;
    rows.sort((a,b)=>priority(a)-priority(b)||(a.ops.yesterday??0)-(b.ops.yesterday??0)||a.totalProfit-b.totalProfit);
    const first=rows.filter(d=>!memory[d.productKey]?.first||d.ops.first<memory[d.productKey].first);
    if(first.length) editMemory(store=>{
      for(const d of first){
        const rec=store[d.productKey]??={};
        if(!rec.first || rec.first>d.ops.first) rec.first=d.ops.first;
      }
    }).catch(failure);
    selection=new Set(rows.filter(d=>selection.has(d.productKey)).map(d=>d.productKey));
  }
  async function editMemory(change){
    await navigator.locks.request(memoryKey,async()=>{
      const store=await get(memoryKey)||{};
      change(store);
      await local.set({[memoryKey]:store});
    });
  }
  function detail(d){
    const o=d.ops, p=o.periods[7];
    const extra=[o.stage==='新品'?'可能为新品 · '+(o.stageDate||o.basis):'','昨日 '+o.status,`7天内 ${p.losses} 天亏损 / ${p.valid} 天利润有效`,
      `前7天 ${money(o.previous.profit)}（${o.previous.valid}/7）`,d.maxLossDate?`窗口最大亏损 ${d.maxLossDate} ${money(-d.maxSingleDayLoss)}`:'',
      p.orders!=null?'支付订单 '+p.orders:'',p.refund!=null?'退款 '+money(p.refund):'',
      o.grossChange!=null?`毛利变化 ${money(o.grossChange)} · 推广费贡献 ${money(o.adImpact)} · 其他已核费用贡献 ${money(Object.values(o.feeImpact).reduce((a,b)=>a+b,0))} · 未解释 ${money(o.unexplained)}`:'',
      o.context,o.decisions[0]?.outcome&&`复查结果 ${o.decisions[0].outcome}`,o.decisions[0]?.note].filter(Boolean);
    return `<details><summary>${esc(d.title)}</summary><p>${esc(extra.join(' · '))}</p></details><small>${esc([d.shop,d.code,o.stage==='新品'?'可能为新品':''].filter(Boolean).join(' · '))}</small>`;
  }
  function table(){
    const list=rows.filter(d=>filter==='全部'||reasons(d).includes(filter));
    if(filter==='利润减少') list.sort((a,b)=>a.ops.delta-b.ops.delta);
    if(filter==='昨日亏损') list.sort((a,b)=>a.ops.yesterday-b.ops.yesterday);
    if(filter==='盈利优化') list.sort((a,b)=>b.totalProfit-a.totalProfit);
    const cell=(val,sub='')=>`<td class="${val<0?'neg':val>0?'pos':''}">${money(val)}<small>${esc(sub)}</small></td>`;
    return `<div class="ops-scroll"><table class="ops-table"><thead><tr><th>商品与依据</th><th>昨日净利</th>${[3,7,14,30].map(n=>`<th>${n}天净利</th>`).join('')}<th>7天环比</th><th>信号与状态</th><th>处理</th></tr></thead><tbody>`+
      list.map(d=>{
        const key=d.productKey, o=d.ops;
        const status=[o.review||o.advice,d.pendingPlans.length?'已有待办':'',d.recentRecs[0]?.verdict].filter(Boolean).join(' · ');
        return `<tr><td><input type="checkbox" aria-label="选择 ${esc(d.title)}" data-pick="${esc(key)}" ${selection.has(key)?'checked':''}>${detail(d)}</td>`+
          cell(o.yesterday,o.status==='有明细'?'':o.status)+[3,7,14,30].map(n=>cell(o.periods[n].profit,`${o.periods[n].valid}/${n}天`)).join('')+
          cell(o.delta)+`<td>${esc(reasons(d).join(' · ')||'常规')}<small>${esc(status)}</small></td><td>${button('open','明细',key)}${button('judge','判断',key)}${button('plan',d.pendingPlans.length?'待办':'加待办',key)}</td></tr>`;
      }).join('')+'</tbody></table>'+(list.length?'':'<div class="ai-empty">此项暂无商品</div>')+'</div>';
  }
  function html(){
    refresh();
    const scope=state.scope, yesterday=ops.shift(ops.today(),-1);
    const filters=['全部','昨日亏损','持续亏损','利润减少','盈利优化','待复查','缺数据'];
    const notice=`北京时间昨日 ${yesterday} · 报表截至 ${scope.toDate||'—'} · ${board.getTableMeta()?.basis||'口径待核对'} · 金额按已有明细累计，分母为自然日`;
    const known=rows.filter(d=>Number.isFinite(d.totalProfit));
    const subtotal=known.reduce((sum,d)=>sum+d.totalProfit,0);
    const combined=known.length===rows.length&&scope.unassignedProfit!=null?subtotal+scope.unassignedProfit:null;
    return `<section class="ops"><div class="ops-flex"><strong>经营巡检</strong><small>${esc(notice)}</small></div>
      <div class="ops-flex"><b>窗口净利润 ${money(combined)}</b><span>昨日有利润数据 ${rows.filter(d=>d.ops.yesterday!==null).length} / ${rows.length} 个</span><span>昨日亏损合计 ${money(rows.reduce((sum,d)=>sum+Math.min(0,d.ops.yesterday??0),0))}</span></div>
      <div class="ops-flex">${filters.map(name=>button('filter',name+' '+rows.filter(d=>name==='全部'||reasons(d).includes(name)).length,name,filter===name?'primary':'ghost')).join('')}
      <span>勾选 <b id="opsCount">${selection.size}</b></span>${button('clear','清空')}${button('start','选择模型分析','', 'primary')}</div>
      ${scope.invalidRows?'<p>所选店铺有 '+scope.invalidRows+' 行日期无效</p>':''}
      ${scope.unassignedRows?`<small>本窗口另有 ${scope.unassignedRows} 行缺少商品编码，未分配净利 ${money(scope.unassignedProfit)}</small>`:''}${table()}
      <div id="opsJobs">${jobList(false)}</div></section>`;
  }
  /* 分析任务列表：同一次启动的几个模型合成一张卡片。最新报表的卡片默认展开，更早的默认折叠；
     用户手动展开/折叠过的，刷新后保持原样。 */
  const JOB_TABS=[['all','全部'],['run','进行中'],['fix','需要处理'],['ok','已完成']];
  const jobTime=at=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  function jobState(j){
    const busy=runner.active.has(j.id), done=j.count??j.items.length;
    if(busy) return {key:j.status==='排队中'?'wait':'run',label:j.status==='排队中'?'排队中':'分析中',group:'run',busy,done};
    if(j.status==='完成') return {key:'ok',label:'完成',group:'ok',busy,done};
    if(j.inFlight) return {key:'part',label:'上次请求未确认',group:'fix',busy,done};
    if(j.status==='有遗漏') return {key:'part',label:'有遗漏',group:'fix',busy,done};
    if(j.status==='中断') return {key:'err',label:'中断',group:'fix',busy,done};
    if(j.status==='已取消') return {key:'wait',label:'已停止',group:'fix',busy,done};
    return {key:'wait',label:'未在本页运行',group:'fix',busy,done};
  }
  function jobHint(j,s){
    const left=j.total-s.done;
    if(s.label==='上次请求未确认') return ['amber','上次请求没有收到结果，可能已经计费。点「继续」会重新提交还没完成的商品。'];
    if(s.key==='part') return ['amber',`漏答 ${left} 个链接，点「补漏」只补这 ${left} 个。`];
    if(s.key==='err'){
      const err=j.error||'原因未记录';
      const tip=/524|超时|timeout/i.test(err)?'服务商那边超时。现在默认边写边传，点「继续」重试；还不行就到「服务商与模型」里点「连接测试」看卡在哪一步。':/401|403|Key/i.test(err)?'请检查这个服务商的 API Key 是否还有效。':'';
      return ['',[err,tip,s.done?`已完成 ${s.done} 个，继续时只补剩下的 ${left} 个。`:''].filter(Boolean).join(' · ')];
    }
    if(j.status==='已取消') return ['amber',s.done?`已完成 ${s.done} 个，点「继续」接着分析剩下的 ${left} 个。`:'点「继续」可以重新开始。'];
    if(s.label==='未在本页运行') return ['amber','可能正在另一个页面运行，或页面关闭后停下了。点「继续」接着分析剩下的 '+left+' 个。'];
    return null;
  }
  function jobRow(j,report){
    const s=jobState(j), pct=j.total?Math.round(s.done/j.total*100):0;
    const cost=j.calls.length&&j.calls.every(c=>c.cost!=null)?'¥'+j.calls.reduce((a,c)=>a+c.cost,0).toFixed(4):'费用未知';
    const log=j.batches.map((b,i)=>[b.stage+' '+(i+1),...(b.issues||[]),...j.calls.slice(b.offset,b.offset+b.calls).map(c=>[c.http,c.error,c.finish,c.elapsed&&c.elapsed+' ms'].filter(Boolean).join(' '))].join(' · '));
    const ops=s.busy?button('stop','停止',j.id,'ghost jb-danger')
      :j.status!=='完成'?button('resume',s.key==='part'&&s.label==='有遗漏'?`补漏 ${j.total-s.done} 个`:'继续',j.id,'primary'):'';
    const hint=jobHint(j,s);
    return `<div class="jb-job"><div class="jb-model"><b>${esc(j.model.name)}</b><small>${esc(j.model.siteName||'')}</small></div>`+
      `<span class="jb-st ${s.key}"><i></i>${esc(s.label)}</span>`+
      `<div class="jb-prog"><div class="jb-bar"><span class="${s.key}" style="width:${s.key==='run'&&!pct?3:pct}%"></span></div>${s.done} / ${j.total} 个链接</div>`+
      `<div class="jb-cost">${j.calls.length} 次请求<small>${esc(cost)}</small></div>`+
      `<div class="jb-ops">${ops}${report?button('report','看报告',report.key):''}</div>`+
      (hint?`<div class="jb-why ${hint[0]}">${esc(hint[1])}</div>`:'')+
      (log.length?`<details class="jb-log" data-jb-log="${esc(j.id)}"${openLogs.has(j.id)?' open':''}><summary>执行记录</summary>${log.map(line=>'<p>'+esc(line)+'</p>').join('')}</details>`:'')+'</div>';
  }
  function jobList(all){
    const sorted=[...jobs].sort((a,b)=>b.at-a.at);
    if(!sorted.length) return all?'<div class="jb-empty">还没有分析任务</div>':'';
    const runs=[];
    for(const j of sorted){
      let run=runs.find(r=>r.id===j.runId);
      if(!run){run={id:j.runId,at:j.at,table:j.table,toDate:j.toDate,scopeKey:j.scopeKey,jobs:[]};runs.push(run);}
      run.jobs.push(j);
    }
    const latest=runs[0];
    const isLatest=r=>r===latest||(r.table&&r.table===latest.table&&r.toDate===latest.toDate);
    const shown=all?runs:[latest];
    const catalog=[...reportView.catalog.values()];
    const count=tab=>shown.reduce((n,r)=>n+r.jobs.filter(j=>tab==='all'||jobState(j).group===tab).length,0);
    const tabs=all?`<div class="jb-tabs">${JOB_TABS.map(([k,v])=>`<button type="button" class="jb-tab${jobTab===k?' on':''}" data-ops="jobTab" data-key="${k}">${v}<b>${count(k)}</b></button>`).join('')}</div>`:'';
    const cards=shown.map(r=>{
      const list=r.jobs.filter(j=>!all||jobTab==='all'||jobState(j).group===jobTab);
      if(!list.length) return '';
      const states=r.jobs.map(jobState), busy=states.some(s=>s.busy);
      /* 默认：最新报表、正在运行的、以及点了「进行中/需要处理/已完成」筛选后的结果展开 */
      const open=openRuns.has(r.id)?openRuns.get(r.id):(!all||jobTab!=='all'||isLatest(r)||busy);
      const tally=['分析中','排队中','完成','有遗漏','中断','已停止','上次请求未确认','未在本页运行']
        .map(label=>[label,states.filter(s=>s.label===label).length]).filter(([,n])=>n)
        .map(([label,n])=>`<span class="jb-st ${states.find(s=>s.label===label).key}"><i></i>${esc(label)} ${n}</span>`).join('');
      const old=r.scopeKey&&r.scopeKey!==scopeKey();
      const hasReport=r.jobs.some(j=>catalog.some(rep=>rep.id===j.id));
      const acts=(busy?button('stopRun','全部停止',r.id,'ghost jb-danger'):'')+(hasReport&&r.jobs.length>1?button('compare','这次的对比',r.id):'');
      return `<details class="jb-run" data-jb-run="${esc(r.id)}"${open?' open':''}><summary class="jb-head">`+
        `<span class="jb-caret" aria-hidden="true">▸</span><span class="jb-title">${esc(r.table||'未命名报表')}</span>`+
        `<span class="jb-meta">${esc([r.toDate&&'截至 '+r.toDate,jobTime(r.at)+' 启动',r.jobs.length+' 个模型'].filter(Boolean).join(' · '))}</span>`+
        (old?'<span class="jb-old" title="续跑会沿用当时的数据和目标">旧报表快照</span>':'')+
        `<span class="jb-tally">${tally}</span><span class="jb-acts">${acts}</span></summary>`+
        list.map(j=>jobRow(j,catalog.find(rep=>rep.id===j.id))).join('')+'</details>';
    }).join('');
    return tabs+(cards||'<div class="jb-empty">这里没有任务</div>');
  }
  function updateJobs(){
    const host=document.getElementById('opsJobs');
    if(host) host.innerHTML=jobList(false);
    const list=document.querySelector('#opsHistory.show .mbody');
    if(list) list.innerHTML=jobList(true);
  }
  function judge(d,reportId){
    refresh();
    const {dialog,body,foot}=form('opsDecision',d.title+' · '+d.shop);
    const rec=memory[d.productKey]||{};
    const decisions=rec.decisions||[];
    const current=rows.find(item=>item.productKey===d.productKey)||d;
    const lastObservation=decisions.find(item=>['继续观察','暂不处理','结束观察'].includes(item.action));
    const activeWatch=(current.ops.watch||current.ops.due)&&lastObservation&&['继续观察','暂不处理'].includes(lastObservation.action)&&!lastObservation.reviewedAt?lastObservation:null;
    const week=current.ops.periods[7];
    const observed=[`报表截至 ${state.scope.toDate||'—'}`,`昨日净利 ${money(current.ops.yesterday)}`,`近7天净利 ${money(week.profit)}（${week.valid}/7天）`].join(' · ');
    const history=decisions.map(item=>`<p>${esc([ops.shift(item.date,0),item.action,item.outcome,item.note,item.reviewNote,item.until&&'复查日 '+item.until].filter(Boolean).join(' · '))}${item.observed?.weekProfit!=null?`<small>复查时近7天净利 ${esc(money(item.observed.weekProfit))}</small>`:''}</p>`).join('');
    body.innerHTML=`<div class="ops-flex"><label>商品阶段 <select id="opsStage">${['','新品','老品'].map(k=>option(k,k||'自动',rec.stage)).join('')}</select></label>
    ${field('上架日期','launch',rec.launch,'date')}</div>${field('商品与市场背景','context',rec.context)}
    <div class="ops-flex"><select id="opsAction">${['仅保存档案','继续观察','暂不处理','判断有误','认可判断','结束观察'].map(k=>option(k,k,'')).join('')}</select>
    ${field('复查日','until',ops.shift(ops.today(),3),'date')}${field('亏损扩大多少元提前复查','limit',30,'number','min="0.01" step="0.01"')}</div>
    <div class="ops-flex"><label class="fld">本次复查结果<select id="opsOutcome">${[['','暂不记录'],['符合预期','符合预期'],['没有明显改善','没有明显改善'],['实际情况与诊断不符','实际情况与诊断不符'],['已采取其他措施','已采取其他措施']].map(([k,v])=>option(k,v,'')).join('')}</select></label><small>${esc(activeWatch?`当前观察 · 复查日 ${activeWatch.until||'未设置'} · 基线近7天净利 ${money(activeWatch.week)}`:'复查时记录当前利润和报表日期，供下次分析参考')}</small></div>
    <small>实际操作通过下方按钮写入调整台账，下次分析会结合实际调整和复查结果。</small>
    ${field('判断或复查说明','note')}<small>当前数据 · ${esc(observed)}</small><div class="ops-history">${history}</div>`;
    foot.innerHTML=button('actual','记录实际调整',d.productKey)+'<button class="btn primary" id="opsSaveDecision">保存</button>';
    const value=k=>body.querySelector(`[data-field="${k}"]`).value.trim();
    foot.querySelector('#opsSaveDecision').onclick=async()=>{
      const action=body.querySelector('#opsAction').value;
      const outcome=body.querySelector('#opsOutcome').value;
      const watch=['继续观察','暂不处理'].includes(action);
      if(watch&&(!value('until')||Number(value('limit'))<=0)) return toast('请填写复查日期和提前复查金额','warn');
      if(action==='结束观察'&&!outcome) return toast('请选择本次复查结果','warn');
      const job=jobs.find(j=>j.id===reportId);
      const at=Date.now(), note=value('note');
      const decision={id:crypto.randomUUID(),action,date:ops.today(),at,note,reportId,model:job?[job.model.siteName,job.model.name].join(' · '):'',
        until:watch?value('until'):'',limit:Number(value('limit')),profit:current.ops.yesterday,week:week.valid===7?week.profit:null,outcome:outcome||'',reviewNote:outcome?note:'',
        observed:{date:state.scope.toDate||'',yesterday:current.ops.yesterday,weekProfit:week.profit,weekValid:week.valid}};
      try{
        await editMemory(store=>{
          const current=store[d.productKey]??={};
          Object.assign(current,{stage:body.querySelector('#opsStage').value,launch:value('launch'),context:value('context')});
          const previous=[...(current.decisions||[])];
          const last=previous.find(item=>['继续观察','暂不处理','结束观察'].includes(item.action));
          const active=last&&['继续观察','暂不处理'].includes(last.action)&&!last.reviewedAt?last:null;
          if(active&&(watch||action==='结束观察'||outcome)) Object.assign(active,{reviewedAt:at,outcome:watch?'重新设定观察期':outcome||'人工结束观察',reviewNote:note,
            observed:decision.observed,closedBy:action});
          if(action!=='仅保存档案') current.decisions=[decision,...previous].slice(0,100);
        });
        dialog.classList.remove('show');
      }catch(error){failure(error);}
    };
  }
  async function saveConfig(next){
    await navigator.locks.request(configKey,async()=>{
      const current=await get(configKey);
      if((current?.version||0)!==(next.version||0)) throw Error('另一页面已更新模型设置，请重新打开');
      next.version=(next.version||0)+1;
      await local.set({[configKey]:next});
      config=next;
    });
  }
  /* 连接测试：按正式分析的方式逐步试一遍，找出「获取列表能用、真正分析不行」卡在哪一步 */
  const PROBE_STEPS=[['list','获取模型列表','看地址和 Key 能不能用，列表里有没有这个模型'],['plain','简单对话','发一句很短的话，看模型能不能正常回复'],
    ['stream','流式返回','看站点能不能边写边传。不能的话，长请求容易被中转站掐断（HTTP 524）'],['json','JSON 模式','看站点接不接受「只回 JSON」的设置'],
    ['real','真实分析一批','用当前报表里的 3 个商品，按正式分析的方式跑一批']];
  let probing=null;
  async function probe(site,model){
    probing?.abort();
    const controller=new AbortController(), signal=controller.signal;
    probing=controller;
    const {dialog,body,foot}=form('opsProbe','连接测试 · '+site.name+' · '+model.name,760);
    document.body.appendChild(dialog);
    const results={}, api=window.__modelApi;
    const secs=ms=>ms==null?'':(ms/1000).toFixed(1)+' 秒';
    const icon={wait:'○',run:'…',ok:'✓',warn:'!',err:'✕',skip:'–'};
    function advice(){
      const tips=[], r=k=>results[k]||{};
      const err=[r('plain').msg,r('stream').msg,r('real').msg].join(' ');
      if(/认证失败|访问被拒|401|403/.test(err)) tips.push('API Key 无效，或这个 Key 没有这个模型的权限。');
      else if(/地址或模型不存在|404/.test(err)) tips.push('模型名或接口地址不对，请对照「获取模型列表」核对。');
      else if(/额度不足/.test(err)) tips.push('账户额度不足，请到服务商那里充值。');
      if(r('list').state==='warn'&&r('list').missing) tips.push('模型列表里没有这个名字，请核对大小写和前缀。');
      if(r('stream').state==='warn') tips.push('这个站不支持流式：建议「每批商品」改成 3 条，「无响应超时」调到 180 秒。');
      if(r('stream').state==='ok'&&model.stream===false) tips.push('站点支持流式，建议在模型设置里打开「流式返回」。');
      if(r('json').state==='warn') tips.push('建议在模型设置里关掉「JSON 模式」，每批可省一次失败请求。');
      if(r('json').state==='err'){
        tips.push(/超时/.test(r('json').msg||'')
          ?(r('real').state==='ok'?'JSON 模式这一步超时，但真实分析开着 JSON 模式也通过了，多半是那一次服务商临时卡住。可以点「重新测试」确认。'
            :'JSON 模式这一步超时。先点「重新测试」；还是超时的话，到模型设置里关掉「JSON 模式」再测。')
          :'JSON 模式这一步失败（'+r('json').msg+'）。可以到模型设置里关掉「JSON 模式」再测。');
      }
      if(r('real').state==='err'&&!tips.length) tips.push('真实分析失败（'+r('real').msg+'）。展开第 5 步的请求记录看具体卡在哪里。');
      if(/截断/.test(r('real').msg||'')) tips.push('输出太长被截断：调小「每批商品」，或把「输出上限」填大一些。');
      /* 流式时只要「首段」等待不超过超时就行；整段返回时整批用时都不能超过超时 */
      const real=r('real');
      if(real.state==='ok'&&!real.streamed&&real.estimate>model.timeout) tips.push(`这个站整段返回，按每批 ${model.batchSize} 条估算单批要 ${real.estimate} 秒，超过「无响应超时」${model.timeout} 秒。建议调小每批商品数，或把超时调大。`);
      if(real.state==='ok'&&real.streamed&&real.first/1000>model.timeout*0.7) tips.push(`模型要等 ${Math.round(real.first/1000)} 秒才开始写，接近「无响应超时」${model.timeout} 秒，建议把超时调大一些。`);
      if(real.state==='ok'&&real.estimate>540) tips.push(`按每批 ${model.batchSize} 条估算单批要 ${real.estimate} 秒，接近单次请求 10 分钟上限，建议调小每批商品数。`);
      if(r('real').state==='warn'&&r('real').issues) tips.push('模型答复了，但部分商品没通过校验（'+r('real').issues+'）。可换更强的模型或调小每批商品数。');
      return tips;
    }
    /* 正在运行的那一步：已等多久、收到多少字、多久没有新内容，帮助判断是在写还是卡住了 */
    function live(r){
      const c=r.log.at(-1), now=Date.now(), sec=Math.round((now-r.t0)/1000);
      const parts=['已等 '+sec+' 秒'];
      if(r.log.length>1) parts.push(`第 ${r.log.length} 次请求`+(r.log.at(-2)?.error?'（'+r.log.at(-2).error+'）':''));
      if(!c||!c.http) parts.push('正在等服务商响应');
      else if(c.chars==null&&c.reasoning==null) parts.push('已连上，等模型开始写');
      else{
        parts.push('已收到正文 '+(c.chars||0)+' 字'+(c.reasoning?' · 思考 '+c.reasoning+' 字':''));
        const size=(c.chars||0)+(c.reasoning||0);
        if(size!==r.lastSize){r.lastSize=size;r.lastGrow=now;}
        const still=Math.round((now-(r.lastGrow||now))/1000);
        parts.push(still>=10?still+' 秒没有新内容':'正在写');
      }
      return parts.join(' · ');
    }
    function draw(){
      if(probing!==controller||!dialog.isConnected) return;
      body.innerHTML='<div class="pb-list">'+PROBE_STEPS.map(([key,label,desc],i)=>{
        const r=results[key]||{state:'wait'};
        const log=(r.log||[]).map(c=>[c.mode,c.format,c.http&&'HTTP '+c.http,c.error,c.note,c.finish,c.first!=null&&'首段 '+secs(c.first),c.chars!=null&&'正文 '+c.chars+' 字',c.reasoning&&'思考 '+c.reasoning+' 字',c.elapsed!=null&&'共 '+secs(c.elapsed)].filter(Boolean).join(' · '));
        const running=r.state==='run';
        return `<div class="pb-step pb-${r.state}"><span class="pb-ico" aria-hidden="true">${icon[r.state]}</span><div class="pb-main"><b>${i+1}. ${esc(label)}</b>`+
          `<small>${esc(r.msg||desc)}</small>${running?`<small class="pb-live" data-pb-live>${esc(live(r))}</small>`:''}`+
          `${log.length&&!running?`<details class="jb-log"><summary>请求记录</summary>${log.map(l=>'<p>'+esc(l)+'</p>').join('')}</details>`:''}</div>`+
          `<span class="pb-ms"${running?' data-pb-ms':''}>${esc(running?secs(Date.now()-r.t0):secs(r.ms))}</span></div>`;
      }).join('')+'</div>';
      const done=PROBE_STEPS.every(([k])=>results[k]&&!['wait','run'].includes(results[k].state));
      if(done){
        const tips=advice(), states=PROBE_STEPS.map(([k])=>results[k].state);
        const failed=states.includes('err'), warned=states.includes('warn')||states.includes('skip');
        const realOk=results.real?.state==='ok';
        /* 只有每一步都通过、也没有建议时才写「全部通过」 */
        const title=!failed&&!warned&&!tips.length?'全部通过'
          :realOk?'可以用于分析，但有以下问题'
          :failed?'有步骤失败':'有需要注意的地方';
        const tone=!failed&&!warned&&!tips.length?'':realOk?' warn':' err';
        const lines=tips.length?tips:failed||warned?['展开上面标黄或标红的步骤，看请求记录里的具体原因。']:['这个模型可以正常用于分析。'];
        body.insertAdjacentHTML('beforeend',`<div class="pb-advice${tone}"><b>${esc(title)}</b>${lines.map(t=>'<p>'+esc(t)+'</p>').join('')}</div>`);
        foot.querySelector('#opsProbeStop').textContent='重新测试';
      }
    }
    foot.innerHTML='<span class="mhint">测试会产生几次很小的请求，第 5 步按正常分析计费</span><button type="button" class="btn" id="opsProbeStop">停止</button>';
    foot.querySelector('#opsProbeStop').onclick=()=>{
      if(probing===controller&&!signal.aborted&&PROBE_STEPS.some(([k])=>!results[k]||['wait','run'].includes(results[k].state))) controller.abort();
      else probe(site,model).catch(failure);
    };
    async function step(key,fn){
      if(!dialog.classList.contains('show')) controller.abort();
      signal.throwIfAborted();
      const r=results[key]={state:'run',log:[],t0:Date.now()};
      draw();
      /* 每秒只更新这一行的文字，不重画整个窗口 */
      const tick=setInterval(()=>{
        if(!dialog.classList.contains('show')) return controller.abort();
        const line=body.querySelector('[data-pb-live]'), ms=body.querySelector('[data-pb-ms]');
        if(line) line.textContent=live(r);
        if(ms) ms.textContent=secs(Date.now()-r.t0);
      },1000);
      try{Object.assign(r,{state:'ok'},await fn(r.log));}
      catch(error){if(signal.aborted) throw error; r.state='err'; r.msg=error.message;}
      finally{clearInterval(tick);}
      r.ms=Date.now()-r.t0;
      draw();
      return r;
    }
    const skip=(key,msg)=>{results[key]={state:'skip',msg};draw();};
    const ask=text=>[{role:'user',content:text}];
    try{
      await step('list',async()=>{
        try{
          const ids=await api.models(site,signal);
          if(!ids.length) return {state:'warn',msg:'接口没有返回模型列表，不影响分析'};
          const has=ids.includes(model.name);
          return has?{msg:`共 ${ids.length} 个模型，包含「${model.name}」`}:{state:'warn',missing:true,msg:`共 ${ids.length} 个模型，列表里没有「${model.name}」`};
        }catch(error){if(signal.aborted) throw error; return {state:'warn',msg:error.message+' · 很多站不开放列表，不影响分析'};}
      });
      const plain=await step('plain',async log=>{
        const text=await api.chat(site,{...model,json:false,stream:false,timeout:60},ask('只回复两个字母：OK'),signal,log);
        return {msg:'收到答复：'+text.trim().slice(0,40)};
      });
      const stream=await step('stream',async log=>{
        await api.chat(site,{...model,json:false,stream:true,timeout:60},ask('只回复两个字母：OK'),signal,log);
        const c=log.at(-1);
        return c.streamed?{msg:`支持，${secs(c.first)}收到第一段`}:{state:'warn',msg:'站点没有按流式返回，长请求可能被中转站掐断'};
      });
      if(plain.state==='err'&&stream.state==='err'){
        skip('json','前两步都失败，已跳过');skip('real','前两步都失败，已跳过');
        return;
      }
      await step('json',async log=>{
        await api.chat(site,{...model,json:true,stream:stream.state==='ok',timeout:60},ask('只返回 JSON：{"ok":true}'),signal,log);
        return log.some(c=>/JSON 模式/.test(c.error||''))?{state:'warn',msg:'不支持 JSON 模式，已自动改用普通文本'}:{msg:'支持'};
      });
      refresh();
      const pick=[...new Set([...rows.filter(focus),...rows])].slice(0,3);
      if(!pick.length) return skip('real','当前没有导入报表，跳过这一步');
      await step('real',async log=>{
        const snapshot={scope:state.scope,meta:board.getTableMeta(),scopeKey:scopeKey(),activePreset:preset(),aiProfile:{habits:state.profile.habits},digests:pick};
        const {run}=await analysis.prepare(snapshot,[analysis.modelVersion(site,model)],state.profile.feedback,{本次目标:pick.length});
        const ids=pick.map((d,i)=>'p'+(i+1)), full=model.review===false;
        const text=await api.chat(site,model,analysis.prompt(run,ids,full),signal,log);
        const result=analysis.validate(text,run,ids,full);
        const c=log.at(-1), seconds=Math.round((Date.now()-log[0].at)/1000);
        const estimate=Math.round(seconds*Math.max(1,model.batchSize)/ids.length);
        const msg=[`${result.items.length} / ${ids.length} 个商品通过校验`,`用时 ${seconds} 秒`,c.chars!=null&&`返回 ${c.chars} 字`,
          c.usage?.total_tokens&&`${c.usage.total_tokens} tokens`,`按每批 ${model.batchSize} 条估算约 ${estimate} 秒`].filter(Boolean).join(' · ');
        const issues=result.issues.join('，');
        return {state:result.items.length===ids.length?'ok':'warn',msg:issues?msg+' · '+issues:msg,issues,estimate,streamed:!!c.streamed,first:c.first||0};
      });
    }catch(error){
      if(!signal.aborted) throw error;
      for(const [key] of PROBE_STEPS) if(!results[key]||results[key].state==='run') results[key]={state:'skip',msg:'已停止'};
      foot.querySelector('#opsProbeStop').textContent='重新测试';
    }finally{if(probing===controller) draw();}
  }
  function manage(){
    const {body,foot}=form('opsModels','服务商与模型');
    body.innerHTML=config.sites.map(site=>`<section><div class="ops-flex"><b>${esc(site.name)}</b><small>${esc(new URL(site.baseUrl).host)}</small>${button('edit','添加模型',site.id)}${button('remove','删除服务商',site.id,'ghost')}</div>`+
      site.models.map(model=>`<div class="ops-flex ops-mrow${model.enabled?'':' off'}">`+
        `<button type="button" class="ops-switch" role="switch" aria-checked="${model.enabled?'true':'false'}" aria-label="${esc((model.enabled?'停用 ':'启用 ')+model.name)}" title="${model.enabled?'已启用，点击停用':'已停用，点击启用'}" data-ops="toggle" data-key="${esc(model.id)}"><i></i></button>`+
        `${button('edit',model.name,model.id)}<span>每批 ${model.batchSize} 条${model.stream===false?' · 不用流式':''}${model.json===false?' · 不用 JSON 模式':''}</span>${button('probe','连接测试',model.id)}${button('remove','删除',model.id,'ghost')}</div>`).join('')+'</section>').join('')||'请添加第一个 OpenAI 兼容接口。';
    foot.innerHTML=button('edit','添加服务商','','primary');
  }
  function edit(id){
    const next=structuredClone(config);
    let site=next.sites.find(s=>s.id===id||s.models.some(m=>m.id===id));
    if(!site){site={id:crypto.randomUUID(),name:'',baseUrl:'',apiKey:'',models:[]}; next.sites.push(site);}
    let model=site.models.find(m=>m.id===id);
    if(!model){model={id:crypto.randomUUID(),name:'',enabled:true,batchSize:6,timeout:90,temperature:0.2,maskShop:true};site.models.push(model);}
    const {body,foot,dialog}=form('opsEdit','模型设置');
    const url=site.baseUrl;
    body.innerHTML=`<div class="ops-flex">${field('服务商名称','site',site.name)}<select id="opsTemplate"><option value="">接口模板</option>${providers.filter(p=>p.baseUrl).map(p=>option(p.id,p.name,'')).join('')}</select></div>
      ${field('接口地址 · 同站模型共用','url',url)}${field('API Key · 留空沿用本站已保存值','key','','password','autocomplete="off"')}
      <div>
        <div class="ops-flex">${field('模型名称','model',model.name,'text','autocomplete="off" placeholder="手动填写或从列表选择"')}<button type="button" class="btn" id="opsFetch">获取列表</button></div>
        <div id="opsNames" role="group" aria-label="可选模型" hidden></div>
      </div>
      <div class="ops-flex">${field('每批商品','size',model.batchSize,'number','min="1" max="35"')}${field('无响应超时（秒）','timeout',model.timeout,'number','min="15" max="300" title="多久没收到新内容算超时"')}${field('温度','temperature',model.temperature,'number','step="0.1" min="0" max="1.5"')}</div>
      <div class="ops-flex">${field('输入价（元/百万 tokens）','input',model.inputPrice,'number','min="0" step="any"')}${field('输出价（元/百万 tokens）','output',model.outputPrice,'number','min="0" step="any"')}${field('输出上限 tokens · 留空不限','maxTokens',model.maxTokens??'','number','min="256" step="1"')}</div>
      <div class="ops-flex">${[['stream','流式返回'],['json','JSON 模式'],['maskShop','店铺化名'],['review','漏答自动补查一次']].map(([k,v])=>`<label><input type="checkbox" data-field="${k}" ${model[k]!==false?'checked':''}>${v}</label>`).join('')}</div>
      <small>流式返回：模型边写边传，中转站不容易因为等太久掐断连接（HTTP 524）。站点不支持时会自动改回整段返回。</small>`;
    foot.innerHTML='<span id="opsTestStatus" role="status"></span><button class="btn" id="opsTest">连接测试</button><button class="btn primary" id="opsSave">保存</button>';
    const input=k=>body.querySelector(`[data-field="${k}"]`);
    const value=k=>input(k).value.trim();
    const modelInput=input('model');
    const choices=body.querySelector('#opsNames');
    const status=foot.querySelector('#opsTestStatus');
    let listRevision=0;
    function resetChoices(){
      listRevision++;
      choices.hidden=true;
      choices.replaceChildren();
      status.textContent='';
    }
    function highlightModel(){
      for(const choice of choices.children){
        const selected=choice.value===value('model');
        choice.classList.toggle('on',selected);
        choice.setAttribute('aria-pressed',String(selected));
      }
    }
    input('url').oninput=resetChoices;
    input('key').oninput=resetChoices;
    modelInput.oninput=highlightModel;
    choices.onclick=event=>{
      const choice=event.target.closest('button');
      if(!choice) return;
      modelInput.value=choice.value;
      highlightModel();
    };
    body.querySelector('#opsTemplate').onchange=e=>{
      const p=providers.find(p=>p.id===e.target.value);
      if(!p) return;
      resetChoices();
      input('url').value=p.baseUrl;input('model').value=p.model;input('site').value=p.name;
    };
    async function submit(mode,revision){
      const endpoint=window.__modelApi.endpoint(value('url'));
      if(!value('site')) throw Error('请填写服务商名称');
      const oldKey=url&&window.__modelApi.endpoint(url)===endpoint?site.apiKey:'';
      const updated={...site,baseUrl:value('url'),name:value('site'),apiKey:value('key')||oldKey};
      if(!updated.apiKey&&!['localhost','127.0.0.1'].includes(new URL(endpoint).hostname)) throw Error('请为当前站点填写 API Key');
      if(!await permission(updated.baseUrl)) throw Error('未授予访问权限');
      if(mode==='list'){
        const ids=await window.__modelApi.models(updated);
        if(!choices.isConnected || revision!==listRevision) return;
        const names=[...new Set(ids.map(id=>String(id).trim()).filter(Boolean))];
        if(!names.length) return '接口未返回可用模型，可手动填写';
        choices.innerHTML=names.map(name=>`<button type="button" class="btn" value="${esc(name)}">${esc(name)}</button>`).join('');
        choices.hidden=false;
        highlightModel();
        return '已获取 '+names.length+' 个模型，点击名称选择';
      }
      if(!value('model')||site.models.some(m=>m.id!==model.id&&m.name===value('model'))) throw Error('请填写本站唯一的模型名');
      if(!value('size')||!value('timeout')||[...body.querySelectorAll('input[type=number]')].some(i=>!i.checkValidity())) throw Error('请核对批量、超时、价格和温度');
      Object.assign(model,{name:value('model'),batchSize:Number(value('size')),timeout:Number(value('timeout')),temperature:Number(value('temperature')),
        inputPrice:value('input')?Number(value('input')):null,outputPrice:value('output')?Number(value('output')):null,
        maxTokens:value('maxTokens')?Number(value('maxTokens')):null,
        stream:input('stream').checked,maskShop:input('maskShop').checked,json:input('json').checked,review:input('review').checked});
      if(mode==='test'){
        /* 用表单里还没保存的设置测试 */
        probe({...updated},structuredClone(model)).catch(failure);
        return '已打开连接测试';
      }
      Object.assign(site,updated);
      await saveConfig(next);
      dialog.classList.remove('show');manage();
    }
    for(const [selector,mode] of [['#opsFetch','list'],['#opsSave','save'],['#opsTest','test']]){
      const btn=dialog.querySelector(selector);
      btn.onclick=async()=>{
        if(mode==='list') resetChoices();
        btn.disabled=true;status.textContent='处理中…';
        try{status.textContent=await submit(mode,listRevision)||'';}catch(error){status.textContent=error.message;}finally{btn.disabled=false;}
      };
    }
  }
  function start(){
    refresh();
    const models=selectedModels();
    if(!models.length) return manage();
    const lists={重点:rows.filter(focus),全部:rows,勾选:rows.filter(d=>selection.has(d.productKey))};
    const original=inspected;
    const {dialog,body,foot}=form('opsStart','独立分析 · 选择范围和模型');
    body.innerHTML=`<div class="ops-flex"><select id="opsRange">${Object.entries(lists).map(([k,v])=>option(k,k+' '+v.length+' 个',selection.size?'勾选':'重点')).join('')}</select><select id="opsGroups"><option value="">选择常用组合</option>${config.groups.map(g=>option(g.name,g.name,'')).join('')}</select></div>`+
      models.map((m,i)=>`<label><input type="checkbox" data-model="${m.id}" ${i<2?'checked':''}> ${esc(m.siteName)} · ${esc(m.name)} · ${m.maskShop?'店铺化名':'原店铺名'}</label>`).join('')+
      `<div class="ops-flex">${field('组合名称','group')}<button class="btn" id="opsKeep">保存组合</button></div><small>发送目标商品的经营摘要、标题、近期调整、人工判断与操盘习惯。任一模型开启店铺化名时本次统一使用化名。每批漏答按设置最多补查一次。</small>`;
    foot.innerHTML='<span role="status"></span><button class="btn primary" id="opsRun">启动分析</button>';
    const checks=[...body.querySelectorAll('[data-model]')];
    const chosen=()=>models.filter((m,i)=>checks[i].checked);
    const groups=body.querySelector('#opsGroups');
    groups.onchange=()=>{
      const group=config.groups.find(g=>g.name===groups.value);
      if(group) checks.forEach(box=>box.checked=group.ids.includes(box.dataset.model));
    };
    body.querySelector('#opsKeep').onclick=async()=>{
      const name=body.querySelector('[data-field=group]').value.trim();
      if(!name||!chosen().length) return toast('请输入组合名称并选择模型','warn');
      try{
        await saveConfig({...config,groups:[...config.groups.filter(g=>g.name!==name),{name,ids:chosen().map(m=>m.id)}]});
        groups.innerHTML=config.groups.map(g=>option(g.name,g.name,name)).join('');
      }catch(error){failure(error);}
    };
    foot.querySelector('#opsRun').onclick=async()=>{
      if(starting) return;
      starting=true;
      try{
        const selected=chosen(), targets=lists[body.querySelector('#opsRange').value];
        if(!targets.length||!selected.length) throw Error('请选择有商品的范围和至少一个模型');
        if(inspected!==original) throw Error('分析依据已变化，请重新选择');
        const snapshot={scope:state.scope,meta:board.getTableMeta(),scopeKey:scopeKey(),activePreset:preset(),aiProfile:{habits:state.profile.habits},digests:targets};
        const overview={全店铺范围商品数:rows.length,昨日有效:rows.filter(d=>d.ops.yesterday!==null).length,昨日亏损:rows.filter(d=>d.ops.yesterday<0).length,
          持续亏损:rows.filter(d=>d.ops.persistent).length,本次目标:targets.length};
        const {run,jobs:newJobs}=await analysis.prepare(snapshot,selected,state.profile.feedback,overview);
        for(const m of selected) if(!await permission(m.endpoint)) throw Error('请授予接口访问权限');
        await lib.checkpoint(newJobs,run);
        jobs.push(...newJobs);
        dialog.classList.remove('show');
        history();
        for(const job of newJobs) execute(job.id);
      }catch(error){foot.querySelector('span').textContent=error.message;}finally{starting=false;}
    };
  }
  function history(){form('opsHistory','分析任务 · 北京时间 · 最新的在最上面',980);updateJobs();}
  async function execute(id,allowUnknown=false){
    try{await runner.execute(id,allowUnknown);}catch(error){failure(error);}finally{updateJobs();}
  }
  async function action(target){
    const {ops:act,key,judge:product,reportId}=target.dataset;
    if(product){
      const job=await lib.job(reportId);
      const run=await lib.run(job.runId);
      const d=run.digests.find(d=>d.productKey===product);
      document.getElementById('reportProductModal')?.classList.remove('show');
      return judge(d,reportId);
    }
    const d=rows.find(d=>d.productKey===key);
    if(act==='filter'||act==='clear'){
      if(act==='filter') filter=key; else selection.clear();
      render();
    }
    if(act==='models') manage();
    if(act==='edit') edit(key);
    if(act==='probe'){
      const site=config.sites.find(s=>s.models.some(m=>m.id===key));
      if(!site) return;
      if(!await permission(site.baseUrl)) throw Error('未授予访问权限');
      probe(site,site.models.find(m=>m.id===key)).catch(failure);
    }
    if(act==='toggle'){
      const next=structuredClone(config);
      const model=next.sites.flatMap(site=>site.models).find(m=>m.id===key);
      model.enabled=!model.enabled;
      /* 先让开关动起来，保存完再刷新列表；保存失败时刷新会把开关拨回原位 */
      if(target.matches('.ops-switch')){
        target.setAttribute('aria-checked',String(model.enabled));
        target.closest('.ops-mrow')?.classList.toggle('off',!model.enabled);
        target.disabled=true;
      }
      try{await saveConfig(next);}
      finally{await new Promise(resolve=>setTimeout(resolve,180));manage();}
    }
    if(act==='remove'){
      const next=structuredClone(config);
      const site=next.sites.find(s=>s.id===key);
      if(site){
        if(!confirm(`删除服务商「${site.name}」和它下面的 ${site.models.length} 个模型吗？保存的 API Key 会一起删除，这个服务商未完成的分析任务将无法继续。已生成的报告不受影响。`)) return;
        next.sites=next.sites.filter(s=>s.id!==key);
      }else{
        const owner=next.sites.find(s=>s.models.some(m=>m.id===key));
        if(!owner) return;
        const model=owner.models.find(m=>m.id===key);
        if(!confirm(`删除模型「${model.name}」吗？已生成的报告不受影响。`)) return;
        owner.models=owner.models.filter(m=>m.id!==key);
      }
      await saveConfig(next);manage();
    }
    if(act==='start') start();
    if(act==='jobs') history();
    if(act==='stop') runner.cancel(key);
    if(act==='stopRun') jobs.filter(j=>j.runId===key).forEach(j=>runner.cancel(j.id));
    if(act==='jobTab'){jobTab=key;updateJobs();}
    if(act==='resume'){
      const job=await lib.job(key);
      if((job.inFlight||job.unknown)&&!confirm('上次请求结果未知，可能已计费。仍要重新提交未完成商品吗？')) return;
      await execute(key,true);
    }
    if(act==='report'||act==='compare'){
      document.getElementById('opsHistory')?.classList.remove('show');
      if(act==='report') reportView.select(key); else reportView.compare(key);
    }
    if(act==='judge') judge(d);
    if(act==='open') board.openLink(d.code,{shops:[d.shop],detailRows:true});
    if(act==='plan'||act==='actual'){
      if(!d) throw Error('请切回该商品所属报表');
      if(act==='plan'&&d.pendingPlans.length) return board.openPlans();
      const note=document.querySelector('#opsDecision [data-field="note"]')?.value.trim();
      const info={...board.splitShop(d.shop),linkId:d.code,title:d.title,reason:note||reasons(d).join(' · ')};
      if(act==='actual'){
        document.getElementById('opsDecision').classList.remove('show');
        board.openRecord(info);
      }else board.openNewPlan({...info,reviewTask:true,item:'核查链接表现',reviewBaseline:core.reviewLink(d,state.scope,preset(),null,[],null).baseline});
    }
  }
  return {init,refresh,html,start,manage,history,rows:()=>rows};
};
