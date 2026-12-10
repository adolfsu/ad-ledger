const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeLinks, snapshotVersion } = require("../bridge/analysis.js");

function setup(n) {
  let progress, report;
  const snapshot = { scopeKey:"scope-A", scope:{fromDate:"2026-12-03",toDate:"2026-12-09"}, syncedAt:1,
    meta:{name:"模拟.csv"}, activePreset:{id:"daily"}, aiProfile:{habits:[]}, records:[], plans:[],
    digests:Array.from({length:n}, (_,i)=>({linkId:`L${i}`,hitFlags:["big_loss_3d"],dailySeries:[],review:{evidenceKeys:["big_loss_3d"]}})) };
  return { snapshot, report:()=>report, call: args=>analyzeLinks(args,snapshot,structuredClone(progress),
    value=>{progress=structuredClone(value);},value=>{report=structuredClone(value);}) };
}
const diagnosis = d => ({linkId:d.linkId,category:"stop",focus:"sales_ad",evidenceKeys:["big_loss_3d"]});

test("分批中断后续跑，重试不重复计数，收齐后发布对应报表", () => {
  const t=setup(12);
  const first=t.call({agent:"测试 Agent"});
  assert.equal(first.links.length,10);
  const firstItems=first.links.slice(0,9).map(diagnosis);
  const half=t.call({analysisId:first.analysisId,items:firstItems});
  assert.equal(t.report(),undefined);
  assert.equal(t.call({analysisId:first.analysisId,items:firstItems}).covered,9);
  assert.deepEqual(t.call({}).links.map(d=>d.linkId),["L9","L10","L11"]);
  const done=t.call({analysisId:half.analysisId,items:half.links.map(diagnosis)});
  assert.equal(done.status,"complete");assert.equal(done.covered,12);
  assert.equal(t.report().scopeKey,"scope-A");assert.equal(t.report().agent,"测试 Agent");
  const reused=t.call({agent:"测试 Agent"});
  assert.equal(reused.analysisId,done.analysisId);assert.equal(reused.reportAgent,"测试 Agent");
  const other=t.call({agent:"豆包工作"});
  assert.notEqual(other.analysisId,done.analysisId);assert.equal(other.covered,0);
  assert.notEqual(t.call({restart:true}).analysisId,done.analysisId);
});

test("越界链接、无依据的分类与旧版本交回不能覆盖当前报告", () => {
  const t=setup(11);const opened=t.call({});const it=diagnosis(opened.links[0]);
  const send = item=>t.call({analysisId:opened.analysisId,items:[item]});
  assert.throws(()=>send({...it,linkId:"L10"}),/本批/);
  assert.throws(()=>send({...it,category:"unknown"}),/category/);
  assert.throws(()=>send({...it,evidenceKeys:["missing"]}),/依据/);
  assert.throws(()=>send({...it,habitId:"unknown"}),/习惯/);
  const version=snapshotVersion(t.snapshot);t.snapshot.syncedAt++;
  assert.equal(snapshotVersion(t.snapshot),version);
  t.snapshot.records.push({linkId:"L0",item:"模拟调整"});
  assert.throws(()=>send(it),/不匹配/);
  assert.equal(t.report(),undefined);assert.equal(t.call({}).covered,0);
});
