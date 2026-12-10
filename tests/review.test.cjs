const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../extension/ai-core.js");

const profile = core.defaultProfile();
const preset = profile.presets[0];
const amount = "商品销售数据-商品销售金额(扣退)", ad = "利润-其中：推广费", profit = "利润-经营利润";

function row(day, value, fields = {}) {
  return { "日期": `2026-12-${String(day).padStart(2, "0")}`, "店铺款式编码": "A", "店铺名称": "测试店", [amount]: 120, [ad]: 50, [profit]: value, ...fields };
}
function assess(rows, options = {}) {
  const {records = [], plans = [], observation, model, ...scopeOptions} = options;
  const settings = {preset, ...scopeOptions};
  const {scope, digests: [d]} = core.buildLinkDigests(rows, records, plans, settings);
  const review = d && core.reviewLink(d, scope, settings.preset, model, profile.habits, observation);
  return {scope, d, review};
}

test("亏损按现行方案判定，引用可追溯到日期、报表和已保存习惯", () => {
  const rows = [row(5, -25), row(6, -40), row(7, -55, {[amount]:100})];
  const {d, review} = assess(rows, {model:{focus:"sales_ad", evidenceKeys:["sales_ad_change", "虚构指标"], habitId:"h_init_loss"}});
  assert.equal(d.profit3d, -120);
  assert.deepEqual([review.severe, review.unhandled, review.attention], [true, true, true]);
  assert.match(review.reason, /¥120.+¥100/);
  assert.match(review.reason, /扣退成交额从 ¥120 降至 ¥100/);
  assert.match(review.action, /2026-12-07/);
  assert.equal(review.habit.id, "h_init_loss");
  assert(!review.evidenceKeys.includes("虚构指标"));
  const highLines = {...preset, thresholds:{...preset.thresholds, bigLoss1d:100, bigLoss3d:150}};
  const revised = assess(rows, {preset:highLines}).review;
  assert.equal(revised.severe, false);
  assert.equal(revised.unhandled, true);
});

test("平衡投产使用区间合计，遇到缺数、非正成交或无正贡献时按数据情况展示", () => {
  const {review} = assess([row(1, 10, {[ad]:30}), row(2, 30, {[amount]:240,[ad]:50})], {days:0});
  assert.match(review.reference, /2026-12-01 至 2026-12-02 平衡投产（盈亏参考）3\.00/);
  for (const value of ["", " ", null, "12abc", "1,2", Infinity]) {
    const result = assess([row(1, 10), row(2, 30, {[ad]:value})]);
    assert.equal(result.scope.incompleteCount, 1);
    assert.equal(result.d, undefined);
  }
  assert.equal(assess([row(1, 5, {[amount]:"1,200.50"})]).d.totalAmount,1200.5);
  assert.equal(assess([row(1, -5, {[amount]:0})]).d.roi, null);
  assert.match(assess([row(1, -50)]).review.reference, /暂无可用值/);
});

test("稳定盈利要求多日稳定成交，报表缺日时不把部分合计标成完整的三日或七日", () => {
  const rows = Array.from({length:7}, (_, i) => row(i+1,50));
  assert.equal(assess(rows).review.stable, true);
  assert.equal(assess([row(7,500,{[amount]:900})]).review.stable, false);
  assert.equal(assess([row(5,-70),row(7,-70)]).d.hitFlags.includes("big_loss_3d"), false);
  assert.equal(assess([row(5,-70),row(6,-70),row(7,-70)]).d.hitFlags.includes("big_loss_7d"), false);
});

test("调整后恶化需要实际调整后的两个连续报表日，旧记录、缺日及未来调整单独处理", () => {
  const records = [{linkId:"A",time:"2026-12-04T12:00"}];
  const rows = [row(5, -10),row(6, -20),row(7, -35)];
  const current = assess(rows, {records});
  assert.equal(current.d.afterAdjustmentWorse, true);
  assert.equal(current.review.attention, true);
  assert.equal(assess(rows, {records,observation:current.review.baseline}).review.attention, false);
  assert.equal(assess([rows[0], rows[2]], {records}).d.afterAdjustmentWorse, false);
  assert.equal(assess(rows, {records:[{linkId:"A",time:"2026-10-01"}]}).d.afterAdjustmentWorse, false);
  const future = assess(rows, {records:[...records,{linkId:"A",time:"2026-12-08"}]});
  assert.equal(future.d.afterAdjustmentWorse, false);
  assert.equal(future.review.watching, true);
  assert.equal(future.review.unhandled, false);
});

test("观察和待办只在同一范围内比较。重复导入、回稳和单纯更换金额线不会触发恶化", () => {
  const rows = Array.from({length:7}, (_, i) => row(i+1,-12));
  const {review:{baseline}} = assess(rows);
  assert.equal(assess(rows,{observation:baseline}).review.escalated,false);
  assert.equal(assess([...rows,row(8,2)],{observation:baseline}).review.attention,false);
  const stricter = {...preset, thresholds:{...preset.thresholds,bigLoss1d:10}};
  assert.equal(assess(rows,{preset:stricter,observation:baseline}).review.escalated,false);
  const worse = [...rows,row(8,-60)];
  assert.equal(assess(worse,{observation:baseline,days:14}).review.escalated,false);
  assert.equal(assess(worse,{observation:baseline,shops:["测试店"]}).review.escalated,false);
  const plans = [{linkId:"A",reviewTask:true,reviewBaseline:baseline}];
  const pending = assess(worse,{plans}).review;
  assert.deepEqual([pending.escalated,pending.pending,pending.attention],[true,true,true]);
  assert.match(pending.reason,/与 2026-12-07 跟进时相比/);
  assert.equal(assess(worse,{plans,observation:pending.baseline}).review.escalated,false);
});

test("旧 AI 自由文字与拟填参数不进入诊断和核查待办，手工记录仍可提供历史事实", () => {
  const legacy = {id:" A ",category:"adjust",urgency:12,reason:"日限额改成 1234",action:"设置投产 1234",_userFixed:true,suggestedPlan:{before:"100",after:"1234"},focus:"任意方向",habitId:"不存在"};
  const [model] = core.normalizeDiagnosisItems([legacy]).items;
  assert.equal(model.linkId,"A"); assert.equal(model.urgency,5); assert.equal(model.focus,"");
  assert(!JSON.stringify(model).includes("1234")); assert.equal(model._userFixed,undefined);
  assert.equal(assess([row(7,-31)],{model}).review.habit,undefined);
  assert.deepEqual(core.normalizePlanSuggestions([{linkId:"A",after:"1234"},{linkId:"A"},{}]),[{linkId:"A"}]);
  const record = {linkId:"A",time:"2026-12-06T11:00",item:"实际调整",before:"80",after:"70"};
  assert.equal(assess([row(7,-31)],{records:[record]}).d.recentRecs[0].after,"70");
});

test("MCP 推回的证据、习惯和报表版本与插件匹配，待办仅保留去重后的链接", t => {
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const {spawnSync} = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adledger-review-mcp-"));
  t.after(() => {
    for (const name of ["diagnosis.json", "proposals.json"]) fs.rmSync(path.join(dir, name), {force:true});
    const reports = path.join(dir, "reports");
    if (fs.existsSync(reports)) { for (const name of fs.readdirSync(reports)) fs.unlinkSync(path.join(reports, name)); fs.rmdirSync(reports); }
    fs.rmdirSync(dir);
  });
  const item = {linkId:"A", category:"adjust", evidenceKeys:["big_loss_3d"], focus:"sales_ad", habitId:"h_init_loss", action:"旧版自由文字"};
  const calls = [["push_diagnosis",{scopeKey:"test-scope",items:[item]}], ["push_plan_suggestions",{scopeKey:"test-scope",planSuggestions:[{linkId:"A",after:"1234"},{linkId:"a"}]}]];
  const input = calls.map(([name,args], id) => JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params:{name,arguments:args}})).join("\n") + "\n";
  const result = spawnSync(process.execPath, [require.resolve("../bridge/mcp.js")], {input, encoding:"utf8", env:{...process.env,DATA_DIR:dir}});
  assert.equal(result.status, 0, result.stderr);
  for (const line of result.stdout.trim().split("\n")) assert.equal(JSON.parse(line).result.isError,false);
  const read = name => JSON.parse(fs.readFileSync(path.join(dir,name), "utf8"));
  const diagnosis = read("diagnosis.json"), [proposal] = read("proposals.json");
  assert.equal(diagnosis.scopeKey,"test-scope");
  assert.deepEqual(diagnosis.items,core.normalizeDiagnosisItems([item]).items);
  assert.equal(proposal.scopeKey,"test-scope");
  assert.deepEqual(proposal.planSuggestions,[{linkId:"a"}]);
});
