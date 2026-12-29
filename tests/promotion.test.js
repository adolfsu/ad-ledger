const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../index.html"), "utf8");
const P = vm.runInNewContext(
  source.slice(source.indexOf("function promoEngine()"), source.indexOf("function startPromo()")) +
    "\npromoEngine()",
  { crypto: require("node:crypto") },
);
function shop(platform = "pdd", id = "01") {
  return { platform, id, key: P.key(platform, id), erp: "演示" + id, name: "演示" + id, account: "演示" };
}
function row(id = "001", cost = "100") {
  return { 日期: "2026-12-01", 商品ID: id, "消耗（分）": cost, "归因成交额（元）": "3", 其他列: "原始值" };
}
function apply(state, b) {
  const { rows, ...meta } = b;
  return P.validate({ ...state, rows: P.merge(state, b).rows, batches: [...state.batches, meta] });
}
test("三平台保留文本、元分、未知列和缺失值，分平台计算", () => {
  for (const [platform, field] of [
    ["pdd", "商品编号"],
    ["dy", "抖音商品ID"],
    ["tb", "宝贝ID"],
  ]) {
    const input = { ...row(), [field]: "001", 点击率: "10%" };
    delete input.商品ID;
    const b = P.batch(shop(platform), [input], "", "导出文件", false);
    const r = b.rows[0];
    assert.equal(r.id, "001");
    assert.equal(r.raw.其他列, "原始值");
    assert.equal(r.ctr, 0.1);
    assert.equal(r.views, null);
    assert.equal(P.totals(b.rows).roas, 3);
  }
});
test("手动与自动身份核对，跨店同码隔离，歧义待确认，人工映射优先并可恢复", () => {
  const a = shop(),
    b = shop("pdd", "02");
  let s = { ...P.empty(), shops: [a, b] };
  assert.throws(() => P.batch(a, [{ ...row(), 店铺ID: "02" }], "", "导出文件", false));
  assert.throws(() => P.batch(a, [row()], "", "导出文件", false, true));
  for (const x of [a, b])
    s = apply(s, P.batch(x, [{ ...row(), 平台: "拼多多", 店铺ID: x.id }], "", "导出文件", false, true));
  const erp = [a, b].map((x) => ({ 店铺名称: x.erp, 商品编码: "001", 店铺款式编码: x.id }));
  assert.equal(P.match(s, a, erp).items[0].code, "01");
  assert.equal(P.match(s, b, erp).items[0].code, "02");
  erp.push({ ...erp[0], 店铺款式编码: "03" });
  assert.equal(P.match(s, a, erp).items[0].code, "");
  s.maps.push({ store: a.key, id: "001", code: "03" });
  s = apply(s, P.batch(a, [row("001", "300")], "", "导出文件", false));
  assert.equal(P.match(P.validate(JSON.parse(JSON.stringify(s))), a, erp).items[0].code, "03");
});
test("重复文件、局部更新、范围覆盖和失败保护", () => {
  const a = shop(),
    batch = (rows, full = false) => P.batch(a, rows, "", "导出文件", full);
  const first = batch([row(), row("002"), { ...row(), 日期: "2026-12-02" }]);
  let s = apply({ ...P.empty(), shops: [a] }, first);
  assert.equal(P.sum(P.merge(s, first).rows, "cost"), 3);
  const old = JSON.stringify(s);
  assert.throws(() => batch([row(), row()]));
  assert.throws(() => batch([row("001", "bad")]));
  assert.throws(() => apply(s, batch([{ ...row(), 计划ID: "p" }])));
  assert.equal(JSON.stringify(s), old);
  s = apply(s, batch([row("001", "200")]));
  assert.equal(P.sum(s.rows, "cost"), 4);
  s = apply(s, batch([row("001", "300")], true));
  assert.equal(s.rows.length, 2);
  assert.equal(P.sum(s.rows, "cost"), 4);
});
