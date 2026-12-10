const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const core = require("../extension/ai-core.js");
const { freeze, compareProducts, tableLookup, tableFingerprint, reportShops } = require("../extension/reports.js");

function snapshot(name) {
  const profile = core.defaultProfile(), preset = profile.presets[0];
  const rows = ["A", "B"].map(linkId => ({ "日期":"2026-12-05", "店铺款式编码":linkId, "商品名称":"样品" + linkId, "店铺名称":"测试店",
    "利润-其中：推广费":50, "利润-经营利润":-10, "商品销售数据-商品销售金额(扣退)":100 }));
  return { ...core.buildLinkDigests(rows, [], [], {preset}), rows, scopeKey:name, meta:{name}, activePreset:preset, aiProfile:profile };
}
function item(linkId, category) { return {linkId, category, evidenceKeys:["period_profit"], focus:"observe"}; }

test("历史报告冻结所选证据、参考和范围，每个具名来源对商品只计最近一次有效判断", () => {
  const data = snapshot("旧表"), scopeKey = data.scopeKey;
  const make = (agent, at, items, others) => freeze({agent, at, id:String(at), scopeKey, items, ...others}, data);
  const first = make("WB", 1, [item("A","stop"), item("B","watch"), item("C","adjust"), item("D","错别字")]);
  assert.equal(first.count, 2);
  assert.equal(first.total, 2);
  assert.equal(first.items[0].reason, "区间经营利润 ¥-10，推广费 ¥50。");
  assert.match(first.items[0].reference, /平衡投产（盈亏参考）2\.50/);
  const numbers = first.items[0].figures;
  assert.deepEqual([numbers.totalAmount,numbers.totalAd,numbers.totalProfit,numbers.profitRate,numbers.roi],[100,50,-10,-10,2.5]);
  assert.deepEqual([numbers.profit1d,numbers.profit3d,numbers.profit7d],[-10,null,null]);
  assert.deepEqual(numbers.daily.at(-1),{date:"2026-12-05",amt:100,ad:50,prof:-10,pr:-10});
  const revised = make("WorkBuddy", 2, [item("A","watch")]);
  const website = make("豆包", 3, [item("A","adjust")], {source:"web_ai"});
  const localAgent = make("豆包", 4, [item("A","stop")]);
  const fixed = make("WB", 5, [{...item("A","adjust"), _userFixed:true}]);
  const anonymous = make("手动导入的 AI 回复", 6, [item("A","watch")]);
  const archived = {...make("Codex", 7, [item("B","stop")]), archived:true};
  const result = compareProducts([first,revised,website,localAgent,fixed,anonymous,archived]);
  assert.deepEqual(result[0].counts, {stop:1, adjust:1, watch:1});
  assert.equal(result[0].history.length, 6);
  assert.deepEqual(result[1].counts, {watch:1});
  const otherScope = freeze({agent:"WB", at:1, scopeKey:"另一张表", items:first.items}, data);
  assert.equal(otherScope.items[0].reference, "");
  assert.equal(otherScope.items[0].figures,null);
  assert.equal(otherScope.total, null);
});

test("近期经营按原表日期、店铺和链接汇总，旧表回填要求原导入批次及区间相符", () => {
  const row = (day,shop,id,sales,ad,profit) => ({"日期":"2026-12-"+day,"店铺名称":shop,"店铺款式编码":id,
    "商品销售数据-商品销售金额(扣退)":sales,"利润-其中：推广费":ad,"利润-经营利润":profit});
  const rows = [row("01","甲店","旧款",12,5,1),row("05","甲店","X",50,0,5),row("06","乙店","x",100,10,14),
    row("09","甲店","x",100,0,-15),row("09","甲店","缺数",30,"",-5)];
  const table = tableLookup(rows,"原始批次","利润表.csv");
  const scoped = table.period(["甲店"]), it = scoped.byId.get("x");
  assert.equal(it.fromDate,"2026-12-03"); assert.equal(it.toDate,"2026-12-09");
  assert.equal(it.totalProfit,-10); assert.equal(it.totalAd,0); assert.equal(it.profitRate,-6.7);
  assert.equal(it.profit7d,null); assert.deepEqual(it.daily.find(d=>d.date==="2026-12-08"),{date:"2026-12-08"});
  assert.equal(table.period([]).byId.get("x").totalProfit,4);
  assert.ok(scoped.ids.has("旧款") && !scoped.byId.has("旧款"));
  assert.ok(scoped.ids.has("缺数") && !scoped.byId.has("缺数"));
  const report = {scopeKey:JSON.stringify(["原始批次","某方案",0,7,["甲店"]]),fromDate:it.fromDate,toDate:it.toDate};
  assert.deepEqual(reportShops({...report,shops:[]}),["甲店"]);
  assert.deepEqual(freeze({...report,items:[item("X","watch")]}).shops,["甲店"]);
  assert.equal(table.original(report).get("x").totalProfit,-10);
  assert.equal(table.original({...report,toDate:"2026-12-08"}),null);
  assert.equal(tableLookup(rows,"同名重导").original(report),null);
});

test("HTTP 隔离并行任务，接收旧报告，重试同一份直推报告不会覆盖原稿或抢占最新位置", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adledger-reports-"));
  process.env.DATA_DIR = dir;
  process.env.BRIDGE_TOKEN = "report-test";
  const { startServer } = require("../bridge/server.js");
  const old = snapshot("旧表");
  old.meta.at = 1796780000000;
  old.scopeKey = JSON.stringify([tableFingerprint(old.meta,old.rows),"daily",1,7,[]]);
  old.analysisVersion = "初次诊断";
  const oldRecord = { id:"legacy-id", agent:"DSH", at:100, scopeKey:old.scopeKey, analysisVersion:old.analysisVersion, items:[item("A","stop")] };
  fs.writeFileSync(path.join(dir, "snapshot.json"), JSON.stringify({...old,syncedAt:200,analysisVersion:"后续新增了待办"}));
  fs.writeFileSync(path.join(dir, "rows.json"), JSON.stringify({syncedAt:200,rows:old.rows}));
  fs.writeFileSync(path.join(dir, "diagnosis.json"), JSON.stringify(oldRecord));
  const legacy = require("../bridge/reports.js").archive(oldRecord,old);
  delete legacy.figureCount;
  for (const it of legacy.items) delete it.figures;
  fs.writeFileSync(path.join(dir,"reports",legacy.remoteKey+".json"),JSON.stringify(legacy));
  // 使用系统分配的空闲端口，测试进程中的配置和数据均与日常安装隔离。
  const server = await startServer(0, "127.0.0.1");
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    const history = path.join(dir,"reports");
    for (const entry of fs.readdirSync(history)) fs.unlinkSync(path.join(history,entry));
    fs.rmdirSync(history);
    for (const entry of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir,entry));
    fs.rmdirSync(dir);
  });
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  async function request(route, body) {
    const response = await fetch(base + route, {headers:{"Content-Type":"application/json", "X-Bridge-Token":"report-test"},
      method:body ? "POST" : "GET", body:body && JSON.stringify(body)});
    assert.equal(response.status,200); return response.json();
  }
  const current = snapshot("本期利润表");
  await request("sync",current);
  const [wb, doubao] = await Promise.all([request("analysis",{agent:"WorkBuddy"}),request("analysis",{agent:"豆包"})]);
  assert.notEqual(wb.analysisId,doubao.analysisId);
  await request("analysis",{agent:"WB",analysisId:wb.analysisId,items:[item("A","stop")]});
  await request("analysis",{agent:"豆包工作",analysisId:doubao.analysisId,items:[item("A","watch"),item("B","watch")]});
  assert.equal((await request("analysis",{agent:"WorkBuddy"})).covered,1);
  await request("analysis",{agent:"WB",analysisId:wb.analysisId,items:[item("B","scale")]});
  const direct = {agent:"Codex",scopeKey:current.scopeKey,id:"direct",items:[item("A","stop")]};
  await request("diagnosis",direct);
  await request("diagnosis",{...direct,id:"newest"});
  const replay = await request("diagnosis",{...direct,items:[item("A","scale"),item("B","scale")]});
  assert.equal(replay.count,1);
  const {diagnosis,historyIds} = await request("diagnosis");
  assert.equal(diagnosis.id,"newest"); assert.equal(historyIds.length,5);
  const reports = await Promise.all(historyIds.map(id => request("diagnosis?report="+id).then(r => r.report)));
  assert.equal(reports.find(r => r.id === "direct").items[0].category,"stop");
  assert.equal(reports.find(r => r.id === "legacy-id").tableName,"旧表");
  const restored = reports.find(r => r.id === "legacy-id");
  assert.equal(restored.items[0].figures.totalAmount,100); assert.equal(restored.items[0].category,"stop"); assert.equal(restored.at,100);
  assert.equal(reports.find(r => r.id === wb.analysisId).count,2);
  assert.equal(reports.find(r => r.id === doubao.analysisId).agent,"豆包工作");
});
