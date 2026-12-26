/* 经营报表的金额、身份和自然日口径。扩展和本机服务共用。 */
(function(root){
  'use strict';
  const norm = value => String(value ?? '').trim().toLowerCase();
  const today = () => new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  function shift(date, days){
    const value = Date.parse(date+'T00:00:00Z');
    return Number.isFinite(value) ? new Date(value+days*86400000).toISOString().slice(0,10) : '';
  }
  function dayOf(row){
    const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[ T])/.exec(String(row['日期']??'').trim());
    if(!match) return '';
    const day = `${match[1]}-${match[2].padStart(2,'0')}-${match[3].padStart(2,'0')}`;
    return shift(day,0)===day ? day : '';
  }
  function number(value){
    const s=String(value??'').trim().replace(/^[¥￥]\s*/, '').replaceAll('，',',');
    if(!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return NaN;
    const n=Number(s.replaceAll(',',''));
    return Number.isFinite(n)?n:NaN;
  }
  const round = n => Math.sign(n)*Math.round(Math.abs(n)*100+1e-8)/100;
  const platforms = {pdd:'pdd',拼多多:'pdd',多多:'pdd',pop:'pdd',dy:'抖音',douyin:'抖音',抖店:'抖音',tb:'淘宝',taobao:'淘宝',tmall:'淘宝',天猫:'淘宝'};
  function identity(shop, code, platform){
    let name=norm(shop), site=norm(platform);
    const parts=/^([^\-－—_/]+)\s*[\-－—_/]\s*(.+)$/.exec(name);
    if(parts && (Object.hasOwn(platforms,parts[1]) || ['淘宝','抖音'].includes(parts[1]))){
      site=parts[1]; name=parts[2];
    }
    return JSON.stringify([Object.hasOwn(platforms,site)?platforms[site]:site,name,norm(code)]);
  }
  function rowKey(row){
    const key=identity(row['店铺名称'], row['店铺款式编码']);
    const shopId=norm(row['店铺编码']);
    if(!shopId) return key;
    const [platform,,code]=JSON.parse(key);
    return JSON.stringify([platform,'#'+shopId,code]);
  }
  function linkMatch(row,id){
    if(id.startsWith('@%')) return ('@'+encodeURIComponent(rowKey(row))).toLowerCase()===id;
    return norm(row.店铺款式编码)===id;
  }
  function directory(rows){
    const byCode=new Map(), names=new Map();
    for(const row of rows){
      const code=norm(row['店铺款式编码']);
      if(!code) continue;
      const key=rowKey(row);
      if(!byCode.has(code)) byCode.set(code,new Set());
      byCode.get(code).add(key);
      names.set(key,row['店铺名称']||'');
    }
    function resolve(rec){
      const key=identity(rec.shop,rec.linkId,rec.platform);
      if(names.has(key)) return key;
      const [platform,shop,code]=JSON.parse(key);
      const matches=[...(byCode.get(code)||[])].filter(id=>{
        const [site,name]=JSON.parse(identity(names.get(id),code));
        return (!shop || shop===name) && (!platform || !site || platform===site);
      });
      return matches.length===1 ? matches[0] : key;
    }
    return {resolve,byCode,names};
  }
  const columns={amt:'商品销售数据-商品销售金额(扣退)',prof:'利润-经营利润',ad:'利润-其中：推广费',gm:'利润-毛利额',cost:'商品销售数据-商品销售成本(扣退)',
    orders:'支付订单数（次数）',refund:'退款合计-退款金额合计',paid:'商品数据-付款金额',
    shipping:'订单费用-快递费（自动匹配）',bills:'订单费用-账单费用（自动匹配）',manual:'订单费用-人工维护',
    packing:'订单费用-包材费（自动匹配）',productFee:'订单费用-商品成本生成费用',classFee:'订单费用-分类单成本生成费用',
    itemFee:'商品费用-人工维护商品费'};
  // 费用汇总及其下属的科目号可能同时出现，仅按汇总字段核对。
  const fees=['ad','shipping','bills','manual','packing','productFee','classFee','itemFee'];
  const empty=Object.fromEntries(Object.keys(columns).map(key=>[key,0]));
  function addRow(days, date, row){
    if(!days.has(date)) days.set(date,{date,...empty});
    const day=days.get(date);
    for(const [key,col] of Object.entries(columns)){
      const value=number(row[col]);
      day[key]=Number.isFinite(value)&&day[key]!==null ? round(day[key]+value) : null;
    }
    if(day.gm!==null && day.prof!==null){
      day.residual=round(day.prof-day.gm+fees.reduce((n,k)=>n+(day[k]??0),0));
    }else day.residual=null;
  }
  function period(days, end, n){
    const start=shift(end,1-n);
    const values=[...days.values()].filter(d=>d.date>=start && d.date<=end);
    const valid=values.filter(d=>d.prof!==null);
    const sum = key => values.length && values.every(d=>d[key]!==null) ? round(values.reduce((a,d)=>a+d[key],0)) : null;
    const totals={start,end,rows:values.length,valid:valid.length,losses:valid.filter(d=>d.prof<0).length,
      profit:sum('prof'),amount:sum('amt'),ad:sum('ad'),gm:sum('gm'),cost:sum('cost')};
    for(const key of ['orders','paid','refund',...fees.slice(1)]){
      const total=sum(key);
      if(total!==null) totals[key]=total;
    }
    return totals;
  }
  function breakdown(current, previous){
    if(![current,previous].every(p=>p.valid===7)) return {};
    const delta=round(current.profit-previous.profit);
    const result={delta};
    if([current,previous].every(p=>p.ad!==null && p.gm!==null)){
      result.grossChange=round(current.gm-previous.gm);
      result.adImpact=round(previous.ad-current.ad);
      result.feeImpact={};
      for(const key of fees.slice(1)){
        if([current,previous].every(p=>Number.isFinite(p[key]))) result.feeImpact[key]=round(previous[key]-current[key]);
      }
      result.unexplained=round(delta-result.grossChange-result.adImpact-Object.values(result.feeImpact).reduce((a,b)=>a+b,0));
    }
    return result;
  }
  function guidance(stage,week){
    if(!(week.profit<0)||week.amount===null) return '';
    if(week.amount<=0) return stage==='新品'?'核查成交、退款与消耗':'结合近期表现核查';
    if(stage==='老品') return '尽快核查';
    return -week.profit/week.amount<=0.05?'新品暂留观察':'核查新品亏损';
  }
  function inspect(entry, shopDates, reportDates, records, end, opts){
    const days=entry.daysMap;
    const now=opts.today||today(), yesterdayDate=shift(now,-1);
    const memory=opts.memory?.[entry.productKey]||{};
    const first=[...days.keys(),memory.first,...records.map(r=>r.time?.slice(0,10))].filter(d=>d && d<=end).sort()[0];
    const complete=Array.from({length:16},(_,i)=>shift(end,-i)).every(d=>shopDates.has(d));
    const stageDate=memory.launch||first;
    const stage=memory.stage||((complete||memory.launch)&&stageDate>=shift(end,-14)&&stageDate<=end?'新品':'老品');
    const basis=memory.stage?'人工指定':memory.launch?'指定上架日期':first<shift(end,-14)?'已有更早记录':complete?'全表首次出现':'历史覆盖不足';
    const periods={};
    for(const n of [3,7,14,30]) periods[n]=period(days,end,n);
    const previous=period(days,shift(end,-7),7);
    const change=breakdown(periods[7],previous);
    const persistent=[7,14].some(n=>periods[n].profit<0 && periods[n].losses>=n/2);
    const yesterday=days.get(yesterdayDate)?.prof??null;
    const status=yesterday!==null?'有明细':days.has(yesterdayDate)?'利润缺失':shopDates.has(yesterdayDate)?'商品缺行':reportDates.has(yesterdayDate)?'店铺缺日':'报表缺日';
    const decisions=memory.decisions||[];
    const lastObservation=decisions.find(item=>['继续观察','暂不处理','结束观察'].includes(item.action));
    const follow=lastObservation&&['继续观察','暂不处理'].includes(lastObservation.action)&&!lastObservation.reviewedAt?lastObservation:null;
    const watch=follow && !records.some(r=>Date.parse(r.createdAt)>follow.at);
    const worse=watch && ((yesterday!==null && yesterday<0 && yesterday <= (follow.profit??0)-follow.limit) ||
      (periods[7].valid===7 && follow.week!=null && periods[7].profit<0 && periods[7].profit<=follow.week-follow.limit));
    const due=watch && now>=follow.until;
    const review=worse?'提前复查':due?'到期复查':watch?follow.action:'';
    const daily=[...days.values()].filter(d=>d.date>=shift(end,-29)&&d.date<=end).sort((a,b)=>a.date.localeCompare(b.date));
    const worst=daily.filter(d=>d.prof<0).sort((a,b)=>a.prof-b.prof)[0];
    const advice=guidance(stage,periods[7]);
    return {first,stage,basis,stageDate,advice,yesterday,yesterdayDate,status,periods,previous,persistent,...change,review,watch:!!watch&&!due&&!worse,
      due:!!(due||worse),daily,worst,context:memory.context||'',decisions:[...new Set([follow,...decisions.slice(0,3)].filter(Boolean))]};
  }
  const api={today,shift,dayOf,number,round,identity,rowKey,linkMatch,directory,addRow,period,inspect,guidance};
  if(typeof module!=='undefined') module.exports=api;
  else root.__ops=api;
})(globalThis);
