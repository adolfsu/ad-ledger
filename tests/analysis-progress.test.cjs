"use strict";

const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// settings 在首次加载时读取环境，先隔离数据目录和本机安装配置。
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "adledger-progress-"));
const token = "progress-test-token";
process.env.DATA_DIR = dataDir;
process.env.LOCALAPPDATA = dataDir;
process.env.BRIDGE_TOKEN = token;
const { BATCH_SIZE } = require("../bridge/analysis.js");
const { startServer, DATA_DIR, FILES } = require("../bridge/server.js");
assert.equal(DATA_DIR, dataDir);

let server;
before(async () => {
  server = await startServer(0);
});
beforeEach(() => {
  for (const name of fs.readdirSync(dataDir)) {
    fs.rmSync(path.join(dataDir, name), { recursive: true, force: true });
  }
});
after(async () => {
  if (server) {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeIdleConnections?.();
    });
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const snapshot = {
  scopeKey: "test-scope",
  meta: { name: "测试报表" },
  digests: Array.from({ length: BATCH_SIZE + 1 }, (_, i) => ({
    linkId: "private-link-" + i, title: "私密商品", shop: "私密店铺",
    totalAmount: 123456.78, totalAd: 65432.19, totalProfit: -98765.43
  }))
};
const progressPath = "/api/analysis/progress";
const auth = { "X-Bridge-Token": token };

async function request(route, { body, headers = auth, status = 200 } = {}) {
  const response = await fetch("http://127.0.0.1:" + server.address().port + route, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  assert.equal(response.status, status, route + " " + (result.msg || ""));
  return result;
}

const health = () => request("/api/health", { headers: {} });
const sync = (body = snapshot) => request("/api/sync", { body });
const analyze = body => request("/api/analysis", { body });
function submit({ analysisId, links }, count = links.length) {
  const items = links.slice(0, count).map(({ linkId }) => ({
    linkId, category: "watch", evidenceKeys: ["period_profit"]
  }));
  return analyze({ analysisId, items });
}

test("无快照时健康检查公开，进度接口校验令牌并返回空结果", async () => {
  const summary = await health();
  assert.equal(summary.authRequired, true);
  assert.equal(summary.analysisProgressFeature, true);
  assert.deepEqual(summary.analysisProgress, []);
  await request(progressPath, { headers: {}, status: 401 });
  await request(progressPath, { headers: { "X-Bridge-Token": "wrong" }, status: 401 });
  const empty = { ok: true, scopeKey: "", analysisVersion: "", total: 0, batchSize: BATCH_SIZE, runs: [] };
  assert.deepEqual(await request(progressPath), empty);
  assert.deepEqual(await request(progressPath, { headers: { Authorization: "Bearer " + token } }), empty);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test("多 Agent 分批提交，进行中优先，同状态按更新时间倒序，完成重试保留时间", async t => {
  const { scopeKey, analysisVersion, linkCount: total } = await sync();
  const startedAt = Date.now();
  let now = startedAt;
  t.mock.method(Date, "now", () => now);
  const [first, second] = await Promise.all([analyze({ agent: "Codex" }), analyze({ agent: "WorkBuddy" })]);
  assert.notEqual(first.analysisId, second.analysisId);
  assert.equal(first.links.length, BATCH_SIZE);
  const initial = (task, agent) => ({
    analysisId: task.analysisId, agent, status: "analyzing", covered: 0, total,
    batchSize: BATCH_SIZE, startedAt, updatedAt: startedAt, finishedAt: null
  });
  const codex = initial(first, "Codex");
  const buddy = initial(second, "WorkBuddy");
  const { runs, ...metadata } = await request(progressPath);
  assert.deepEqual(metadata, { ok: true, scopeKey, analysisVersion, total, batchSize: BATCH_SIZE });
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.find(r => r.agent === "Codex"), codex);
  assert.deepEqual(runs.find(r => r.agent === "WorkBuddy"), buddy);

  now++;
  const firstNext = await submit(first, 1);
  Object.assign(codex, { covered: 1, updatedAt: now });
  now++;
  const secondNext = await submit(second);
  Object.assign(buddy, { covered: BATCH_SIZE, updatedAt: now });
  assert.deepEqual((await request(progressPath)).runs, [buddy, codex]);
  const summary = await health();
  assert.equal(summary.tableName, snapshot.meta.name);
  assert.equal(summary.linkCount, total);
  assert.deepEqual(summary.analysisProgress, [buddy, codex]);
  assert.doesNotMatch(JSON.stringify(summary.analysisProgress), /items|linkId|private-link|私密商品|私密店铺|123456[.]78|65432[.]19|98765[.]43/);

  now++;
  assert.equal((await submit(secondNext)).status, "complete");
  Object.assign(buddy, { status: "complete", covered: total, updatedAt: now, finishedAt: now });
  assert.deepEqual((await request(progressPath)).runs, [codex, buddy]);
  now++;
  assert.equal((await submit(firstNext)).status, "complete");
  Object.assign(codex, { status: "complete", covered: total, updatedAt: now, finishedAt: now });
  now++;
  await submit(secondNext);
  assert.deepEqual((await request(progressPath)).runs, [codex, buddy]);
  assert.deepEqual((await health()).analysisProgress, [codex, buddy]);
  assert.equal((await request("/api/diagnosis")).historyIds.length, 2);
});

test("重复链接按分析接口去重，有效重提交刷新时间，查询和无效提交保留进度", async t => {
  await sync({ ...snapshot, digests: [...snapshot.digests, snapshot.digests[0]] });
  const task = await analyze({ agent: "Codex" });
  const partial = await submit(task, 1);
  const { total, runs: [beforeRetry] } = await request(progressPath);
  assert.equal(total, partial.total);
  assert.equal(beforeRetry.total, partial.total);
  const now = beforeRetry.updatedAt + 1000;
  t.mock.method(Date, "now", () => now);
  await request("/api/analysis", { body: { analysisId: task.analysisId, items: [] }, status: 400 });
  await analyze({ analysisId: task.analysisId });
  assert.deepEqual((await health()).analysisProgress, [beforeRetry]);
  await submit(task, 1);
  assert.deepEqual((await request(progressPath)).runs, [{ ...beforeRetry, covered: 1, updatedAt: now }]);
});

test("同一范围切换分析版本，旧任务立即不可见，重新分析使用新 ID", async () => {
  const previous = await sync();
  const oldTask = await analyze({ agent: "Codex" });
  await submit(oldTask, 1);
  const current = await sync({ ...snapshot, activePreset: { id: "new-preset" } });
  assert.equal(current.scopeKey, previous.scopeKey);
  assert.notEqual(current.analysisVersion, previous.analysisVersion);
  const progress = await request(progressPath);
  assert.equal(progress.analysisVersion, current.analysisVersion);
  assert.deepEqual(progress.runs, []);
  assert.deepEqual((await health()).analysisProgress, []);
  await request("/api/analysis", { body: { analysisId: oldTask.analysisId }, status: 409 });
  const fresh = await analyze({ agent: "Codex" });
  assert.notEqual(fresh.analysisId, oldTask.analysisId);
  assert.deepEqual((await request(progressPath)).runs.map(r => r.analysisId), [fresh.analysisId]);
});

test("兼容旧版单任务文件，查询只读且仅暴露进度字段", async () => {
  const { analysisVersion, linkCount: total } = await sync();
  const legacy = {
    id: "legacy-run", version: analysisVersion, agent: "Codex",
    items: [snapshot.digests[0]], shop: "私密店铺", totalProfit: -98765.43
  };
  const saved = JSON.stringify(legacy);
  fs.writeFileSync(FILES.analysis, saved);
  const expected = {
    analysisId: legacy.id, agent: legacy.agent, status: "analyzing", covered: 1, total,
    batchSize: BATCH_SIZE, startedAt: null, updatedAt: null, finishedAt: null
  };
  assert.deepEqual((await health()).analysisProgress, [expected]);
  assert.deepEqual((await request(progressPath)).runs, [expected]);
  assert.equal(fs.existsSync(FILES.runs), false);
  fs.writeFileSync(FILES.runs, "[]");
  assert.deepEqual((await request(progressPath)).runs, [expected]);
  assert.equal(fs.readFileSync(FILES.runs, "utf8"), "[]");
  assert.equal(fs.readFileSync(FILES.analysis, "utf8"), saved);

  const finishedAt = Date.now();
  fs.writeFileSync(FILES.runs, JSON.stringify([{ ...legacy, items: snapshot.digests, finishedAt }]));
  assert.deepEqual((await health()).analysisProgress, [
    { ...expected, status: "complete", covered: total, finishedAt, updatedAt: finishedAt }
  ]);
});
