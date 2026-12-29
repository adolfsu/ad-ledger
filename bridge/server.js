#!/usr/bin/env node
/* 投放利润看板 · 本地 Agent 接口服务（零依赖，仅监听本机 127.0.0.1）
 *
 * 职责：
 *   1. 接收 Edge / Chrome 扩展推送的最新利润看板快照、原始明细行、预设方案与三本档案，自动落盘到 bridge/data/；
 *   2. 暴露本机 HTTP JSON 接口，供 Codex / WorkBuddy / 任意本地 Agent 直接读取数据与预设；
 *   3. 接收外部 Agent 推回的「分类诊断卡片」和「规则/习惯修改建议单 / 调整计划提议」，由插件拉取并在界面中展示与确认。
 *
 * 启动方式：
 *   node bridge/server.js
 *   或双击项目根目录的「启动本地AI接口.bat」
 *
 * 可选环境变量：
 *   PORT=3847            监听端口（默认 3847）
 *   BRIDGE_TOKEN=xxx     可选访问令牌（设置后请求需带 X-Bridge-Token 或 Authorization: Bearer）
 *   DATA_DIR=...         自定义数据落盘目录（默认 bridge/data）
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const HOST = "127.0.0.1";
const startedAt = Date.now();
const { port: PORT, token: TOKEN, dataDir: DATA_DIR } = require("./settings.js");
const MAX_BODY_BYTES = 64 * 1024 * 1024; // 64 MB，容得下十万行以上原始明细
const { normalizeDiagnosisItems, normalizePlanSuggestions } = require("../extension/ai-core.js");
const { BATCH_SIZE, analyzeLinks, snapshotVersion, digestForAgent } = require("./analysis.js");
const history = require("./reports.js");
const storage = require("./storage.js");
const { agentName } = require("../extension/reports.js");

fs.mkdirSync(DATA_DIR, { recursive: true });

const FILES = {
  snapshot: path.join(DATA_DIR, "snapshot.json"),
  rows: path.join(DATA_DIR, "rows.json"),
  presets: path.join(DATA_DIR, "presets.json"),
  diagnosis: path.join(DATA_DIR, "diagnosis.json"),
  analysis: path.join(DATA_DIR, "analysis-progress.json"),
  runs: path.join(DATA_DIR, "analysis-runs.json"),
  proposals: path.join(DATA_DIR, "proposals.json")
};

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = fs.readFileSync(file, "utf8");
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

/* 原子写盘：先写临时文件再 rename，防止外部 Agent 并发读到半截 JSON */
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function setCors(req, res) {
  const origin = req.headers.origin || "";
  if (/^(chrome-extension|extension|moz-extension):\/\//i.test(origin) || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Bridge-Token, Authorization");
}

function sendJson(req, res, status, data) {
  setCors(req, res);
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function checkAuth(req) {
  if (!TOKEN) return true;
  const h1 = String(req.headers["x-bridge-token"] || "").trim();
  if (h1 && h1 === TOKEN) return true;
  const auth = String(req.headers.authorization || "").trim();
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return !!(m && m[1].trim() === TOKEN);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("请求体过大（超过 64MB 上限）"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const txt = Buffer.concat(chunks).toString("utf8").trim();
      if (!txt) return resolve({});
      try { resolve(JSON.parse(txt)); }
      catch (_) { reject(Object.assign(new Error("请求体不是合法 JSON"), { status: 400 })); }
    });
    req.on("error", (err) => reject(err));
  });
}

function analysisTotal(snap) {
  // 与 analyzeLinks 一致，同一个 linkId 只计一次。
  if (!Array.isArray(snap?.digests)) return 0;
  return new Set(snap.digests.map(d => d?.linkId)).size;
}

function getAnalysisProgress(snap, total = analysisTotal(snap)) {
  if (!snap?.analysisVersion) return [];
  const stored = readJson(FILES.runs, []);
  const runs = Array.isArray(stored) && stored.length ? stored : [readJson(FILES.analysis, null)];

  // /api/health 免鉴权，只返回进度字段，不展开任务或诊断内容。
  return runs.filter(run => run?.version === snap.analysisVersion && typeof run.id === "string")
    .map(run => {
      const covered = Array.isArray(run.items) ? run.items.length : 0;
      const startedAt = Number.isFinite(run.startedAt) ? run.startedAt : null;
      const finishedAt = Number.isFinite(run.finishedAt) ? run.finishedAt : null;
      const updatedAt = Number.isFinite(run.updatedAt) ? run.updatedAt : finishedAt ?? startedAt;
      return {
        analysisId: run.id,
        agent: agentName(run.agent),
        status: finishedAt || (total > 0 && covered >= total) ? "complete" : "analyzing",
        covered, total, batchSize: BATCH_SIZE,
        startedAt, updatedAt, finishedAt
      };
    })
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "analyzing" ? -1 : 1;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
}

function getHealthSummary() {
  const snap = readJson(FILES.snapshot, null);
  const diag = readJson(FILES.diagnosis, null);
  const props = readJson(FILES.proposals, []);
  const pendingCount = Array.isArray(props) ? props.filter((p) => p && p.status === "pending").length : 0;
  return {
    ok: true,
    app: "adledger-bridge",
    version: "1.2.2", reportHistory: true, reportFigures:true, versionedRows:true,
    startedAt,
    host: HOST,
    port: PORT,
    authRequired: !!TOKEN,
    dataDir: DATA_DIR,
    lastSyncAt: snap ? snap.syncedAt || null : null,
    scopeKey: snap?.scopeKey || "", analysisVersion: snap?.analysisVersion || "",
    analysisProgressFeature: true,
    analysisProgress: getAnalysisProgress(snap),
    tableName: snap && snap.meta ? snap.meta.name || "" : "",
    linkCount: snap && Array.isArray(snap.digests) ? snap.digests.length : 0,
    rowCount: snap ? Number(snap.rowCount) || 0 : 0,
    recordCount: snap && Array.isArray(snap.records) ? snap.records.length : 0,
    planCount: snap && Array.isArray(snap.plans) ? snap.plans.length : 0,
    hasExternalDiagnosis: !!(diag && Array.isArray(diag.items) && diag.items.length),
    diagnosisAt: diag ? diag.at || null : null,
    pendingProposalCount: pendingCount
  };
}

async function handleRequest(req, res) {
  const origin = req.headers.origin;
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host || "") ||
      (origin && !/^(chrome-extension|moz-extension|extension):\/\/[\w-]+$/i.test(origin) && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin))) {
    return sendJson(req, res, 403, { ok: false, msg: "看板接口仅接受本机调用" });
  }
  if (req.method === "OPTIONS") {
    setCors(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  const parsed = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";

  /* 根路径：导航概览，免鉴权方便在浏览器检查服务是否存活 */
  if (req.method === "GET" && pathname === "/") {
    return sendJson(req, res, 200, {
      ok: true,
      name: "投放利润看板 · 本地 Agent 接口服务",
      health: getHealthSummary(),
      endpoints: [
        "GET  /api/health      健康状态与同步概览",
        "POST /api/sync        [插件调用] 推送最新看板数据与档案",
        "GET  /api/snapshot    读取每链接体检摘要 + 三本档案 + 调整记录与计划",
        "GET  /api/rows        按条件查询原始逐日明细行（?linkId=&shop=&from=&to=&limit=）",
        "GET  /api/presets     读取所有分析预设方案、个人操盘习惯本与纠偏反馈",
        "GET  /api/diagnosis   读取最新外部 Agent 推回的诊断结果",
        "GET  /api/diagnosis?report=<historyId> 读取指定历史报告与当时的报表依据",
        "POST /api/diagnosis   [Agent调用] 推回分类诊断结果，看板直接渲染卡片",
        "GET  /api/proposals   读取待确认的规则优化与调整计划提议",
        "POST /api/proposals   [Agent调用] 推回规则/习惯修改建议或调整计划提议",
        "POST /api/proposals/ack [插件调用] 标记提议已处理"
      ],
      docs: "详见项目内 bridge/AGENT_API.md"
    });
  }

  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(req, res, 200, getHealthSummary());
  }

  if (!checkAuth(req)) {
    return sendJson(req, res, 401, { ok: false, msg: "令牌无效或缺失（请传 X-Bridge-Token）" });
  }

  try {
    if (req.method === "GET" && pathname === "/api/promotion/schedule") {
      const now = new Date(Date.now() + 8 * 3600000);
      return sendJson(req,res,200,{day:now.toISOString().slice(0,10),due:now.getUTCHours()>=9});
    }
    if (pathname === "/api/promotion") {
      const file = path.join(DATA_DIR,"promotion.json");
      if(req.method === "GET") return sendJson(req,res,200,readJson(file,{syncedAt:null,rows:[]}));
      if(req.method === "POST") {
        const {rows}=await readBody(req);
        const ids=["platform","shop","id","code","date"];
        const metrics=["cost","gmv","orders","views","clicks","ctr","cpc","cvr","favorites","cart","roas"];
        if(!Array.isArray(rows)||!rows.every(row=>row && ids.every(k=>typeof row[k]==="string") &&
          metrics.every(k=>row[k]===null||Number.isFinite(row[k])) && Object.keys(row).every(k=>ids.includes(k)||metrics.includes(k)))) {
          return sendJson(req,res,400,{error:"需要逐日推广摘要"});
        }
        writeJson(file,{syncedAt:Date.now(),rows});
        return sendJson(req,res,200,{ok:true,count:rows.length});
      }
    }
    if (req.method === "GET" && pathname === "/api/analysis/progress") {
      const snap = readJson(FILES.snapshot, null);
      const total = analysisTotal(snap);
      return sendJson(req, res, 200, {
        ok: true,
        scopeKey: snap?.scopeKey || "",
        analysisVersion: snap?.analysisVersion || "",
        total, batchSize: BATCH_SIZE,
        runs: getAnalysisProgress(snap, total)
      });
    }

    /* ---------- 1. 插件推送最新状态 ---------- */
    if (req.method === "POST" && pathname === "/api/sync") {
      const body = await readBody(req);
      const now = Date.now();
      const rows = Array.isArray(body.rows) ? body.rows : null;
      if(rows && body.rowCount!=null && Number(body.rowCount)!==rows.length) return sendJson(req,res,400,{ok:false,msg:"声明的明细行数与实际行数不一致"});
      const snapshot = {
        syncedAt: now,
        syncedAtIso: new Date(now).toISOString(),
        boardVersion: body.boardVersion || "",
        meta: body.meta || null,
        scope: body.scope || {},
        scopeKey: String(body.scopeKey || ""),
        rowCount: rows ? rows.length : (Number(body.rowCount) || 0),
        headers: Array.isArray(body.headers) ? body.headers : [],
        digests: Array.isArray(body.digests) ? body.digests : [],
        activePreset: body.activePreset || null,
        aiProfile: body.aiProfile || null,
        actionStats: body.actionStats || null,
        records: Array.isArray(body.records) ? body.records : [],
        plans: Array.isArray(body.plans) ? body.plans : []
      };
      snapshot.analysisVersion = snapshotVersion(snapshot);

      const profile = body.aiProfile || {};
      writeJson(FILES.presets, {
        syncedAt: now,
        activePresetId: profile.activePresetId || "",
        activePreset: body.activePreset || null,
        presets: Array.isArray(profile.presets) ? profile.presets : [],
        habits: Array.isArray(profile.habits) ? profile.habits : [],
        feedback: Array.isArray(profile.feedback) ? profile.feedback : [],
        actionStats: body.actionStats || null
      });

      storage.stageRows(FILES,snapshot,rows,readJson,writeJson);
      writeJson(FILES.snapshot, snapshot);
      return sendJson(req, res, 200, {
        ok: true,
        syncedAt: now,
        batchId: snapshot.batchId, scopeKey: snapshot.scopeKey, analysisVersion: snapshot.analysisVersion,
        linkCount: snapshot.digests.length,
        rowCount: snapshot.rowCount
      });
    }

    if (req.method === "POST" && pathname === "/api/analysis") {
      const args = await readBody(req);
      const snapshot = readJson(FILES.snapshot, null);
      const previous = readJson(FILES.analysis, null);
      const version = snapshot?.analysisVersion || (snapshot?.digests && snapshotVersion(snapshot));
      const runs = readJson(FILES.runs, previous ? [previous] : []).filter(r => r.version === version);
      const owner = agentName(args?.agent).toLowerCase();
      const saved = args?.analysisId ? runs.find(r => r.id === args.analysisId) : runs.find(r => agentName(r.agent).toLowerCase() === owner);
      const result = analyzeLinks(args, snapshot, saved, run => {
        writeJson(FILES.runs, [...runs.filter(r => r !== saved), run]);
        writeJson(FILES.analysis, run);
      }, report => history.publish(report, snapshot, FILES.diagnosis, writeJson));
      return sendJson(req, res, 200, result);
    }

    /* ---------- 2. Agent 读取体检快照 ---------- */
    if (req.method === "GET" && pathname === "/api/snapshot") {
      const snap = readJson(FILES.snapshot, null);
      if (!snap) {
        return sendJson(req, res, 404, {
          ok: false,
          msg: "尚未收到看板推送的数据，请在 Edge 投放利润看板插件的「🤖 AI 诊断 → 🔌 本地接口」点一次「立即推送」"
        });
      }
      const shopQ = (parsed.searchParams.get("shop") || "").trim().toLowerCase();
      const flagQ = (parsed.searchParams.get("flag") || "").trim();
      const preCatQ = (parsed.searchParams.get("localCategory") || "").trim().toLowerCase();
      const minAd = Number(parsed.searchParams.get("minAd")) || 0;
      const limit = Number(parsed.searchParams.get("limit")) || 0;

      let digests = Array.isArray(snap.digests) ? snap.digests : [];
      if (shopQ) digests = digests.filter((d) => String(d.shop || "").toLowerCase().includes(shopQ));
      if (flagQ) digests = digests.filter((d) => Array.isArray(d.hitFlags) && d.hitFlags.includes(flagQ));
      if (preCatQ) digests = digests.filter((d) => String(d.localCategory || "").toLowerCase() === preCatQ);
      if (minAd > 0) digests = digests.filter((d) => Number(d.totalAd || 0) >= minAd);
      const totalMatched = digests.length;
      if (limit > 0) digests = digests.slice(0, limit);

      return sendJson(req, res, 200, Object.assign({}, snap, {
        totalDigests: (snap.digests || []).length,
        matchedDigests: totalMatched,
        digests:digests.map(digestForAgent)
      }));
    }

    /* ---------- 3. Agent 查询原始明细行 ---------- */
    if (req.method === "GET" && pathname === "/api/rows") {
      const box = storage.currentRows(FILES,readJson);
      if (!box || !Array.isArray(box.rows)) {
        return sendJson(req, res, 404, { ok: false, msg: "暂无原始明细行数据，请先在看板导入利润表并推送" });
      }
      const expectedBatch=parsed.searchParams.get("batchId");
      if(expectedBatch && expectedBatch!==box.batchId) return sendJson(req,res,409,{ok:false,msg:"报表已切换，请重新读取快照"});
      const linkId = (parsed.searchParams.get("linkId") || "").trim().toLowerCase();
      const shop = (parsed.searchParams.get("shop") || "").trim().toLowerCase();
      const from = (parsed.searchParams.get("from") || "").trim();
      const to = (parsed.searchParams.get("to") || "").trim();
      const limit = Math.max(1, Math.min(5000, Number(parsed.searchParams.get("limit")) || 500));

      let rows = box.rows;
      if (linkId) {
        const {linkMatch}=require('../extension/operations');
        rows=rows.filter(row=>linkMatch(row,linkId));
      }
      if (shop) rows = rows.filter((r) => String(r["店铺名称"] || "").toLowerCase().includes(shop));
      if (from) rows = rows.filter((r) => String(r["日期"] || "").slice(0, 10) >= from);
      if (to) rows = rows.filter((r) => String(r["日期"] || "").slice(0, 10) <= to);

      return sendJson(req, res, 200, {
        ok: true,
        syncedAt: box.syncedAt || null,
        batchId: box.batchId || null,
        total: rows.length,
        returned: Math.min(rows.length, limit),
        truncated: rows.length > limit,
        rows: rows.slice(0, limit)
      });
    }

    /* ---------- 4. Agent 读取预设方案与三本档案 ---------- */
    if (req.method === "GET" && pathname === "/api/presets") {
      const data = readJson(FILES.presets, null);
      if (!data) {
        return sendJson(req, res, 404, { ok: false, msg: "尚未同步预设方案与习惯档案" });
      }
      return sendJson(req, res, 200, Object.assign({ ok: true }, data));
    }

    /* ---------- 5. 读取 / 推回外部诊断结果 ---------- */
    if (req.method === "GET" && pathname === "/api/diagnosis") {
      if (parsed.searchParams.has("report")) {
        const report = history.get(parsed.searchParams.get("report"));
        return sendJson(req, res, report ? 200 : 404, { ok: !!report, report });
      }
      const diag = readJson(FILES.diagnosis, null);
      return sendJson(req, res, 200, { ok: true, diagnosis: diag, historyIds: history.keys() });
    }

    if (req.method === "POST" && pathname === "/api/diagnosis") {
      const body = await readBody(req);
      if (!Array.isArray(body.items) || !body.items.length) {
        return sendJson(req, res, 400, { ok: false, msg: "请传入非空的 items 数组（每项至少包含 linkId 和 category）" });
      }
      const { items } = normalizeDiagnosisItems(body);
      if (!items.length) {
        return sendJson(req, res, 400, { ok: false, msg: "items 中没有有效的诊断条目（需含 linkId）" });
      }
      const now = Date.now();
      const record = {
        id: String(body.id || ("diag_" + now + "_" + Math.random().toString(36).slice(2, 6))),
        at: now,
        atIso: new Date(now).toISOString(),
        source: "external_agent",
        agent: agentName(body.agent),
        presetId: String(body.presetId || "").trim(),
        scopeKey: String(body.scopeKey || ""),
        analysisVersion: String(body.analysisVersion || ""),
        summary: String(body.summary || "").trim(),
        items
      };
      const saved = history.publish(record, readJson(FILES.snapshot, null), FILES.diagnosis, writeJson);
      return sendJson(req, res, 200, {
        ok: true,
        id: record.id,
        count: saved.count,
        msg: `已保存来自 ${saved.agent} 的 ${saved.count} 条诊断结果，切回看板即可查看`
      });
    }

    /* ---------- 6. 读取 / 推回 规则修改建议 & 调整计划提议 ---------- */
    if (req.method === "GET" && pathname === "/api/proposals") {
      const list = readJson(FILES.proposals, []);
      const showAll = parsed.searchParams.get("all") === "1";
      const items = Array.isArray(list)
        ? (showAll ? list : list.filter((p) => p && p.status === "pending"))
        : [];
      return sendJson(req, res, 200, { ok: true, proposals: items });
    }

    if (req.method === "POST" && pathname === "/api/proposals") {
      const body = await readBody(req);
      const hasRules = !!(body.ruleUpdates && typeof body.ruleUpdates === "object");
      const planSuggestions = normalizePlanSuggestions(body.planSuggestions);
      const hasPlans = planSuggestions.length > 0;
      if (!hasRules && !hasPlans) {
        return sendJson(req, res, 400, {
          ok: false,
          msg: "请至少提供 ruleUpdates（阈值/习惯修改建议）或 planSuggestions（待确认调整计划）之一"
        });
      }
      const now = Date.now();
      const prop = {
        id: String(body.id || ("prop_" + now + "_" + Math.random().toString(36).slice(2, 6))),
        at: now,
        atIso: new Date(now).toISOString(),
        status: "pending",
        agent: String(body.agent || "本地 Agent").trim(),
        title: String(body.title || "来自本地 Agent 的优化建议").trim(),
        note: String(body.note || "").trim(),
        ruleUpdates: hasRules ? body.ruleUpdates : null,
        scopeKey: String(body.scopeKey || ""),
        planSuggestions
      };
      await storage.addProposal(FILES.proposals,writeJson,prop);
      return sendJson(req, res, 200, {
        ok: true,
        id: prop.id,
        msg: "建议单已推送，等待用户在看板内审核确认后生效"
      });
    }

    if (req.method === "POST" && pathname === "/api/proposals/ack") {
      const body = await readBody(req);
      const ids = new Set((Array.isArray(body.ids) ? body.ids : [body.id]).filter(Boolean).map(String));
      const status = body.status === "dismissed" ? "dismissed" : "applied";
      let changed = 0;
      await storage.editProposals(FILES.proposals,writeJson,list=>list.map(p=>{
        if (p && ids.has(String(p.id))) {
          changed++;
          return Object.assign({}, p, { status, handledAt: Date.now() });
        }
        return p;
      }));
      return sendJson(req, res, 200, { ok: true, updated: changed });
    }

    return sendJson(req, res, 404, { ok: false, msg: "未知接口路径：" + pathname });
  } catch (e) {
    const code = (e && e.status) || 500;
    return sendJson(req, res, code, { ok: false, msg: String((e && e.message) || e) });
  }
}

function startServer(port, host) {
  const snapshot = readJson(FILES.snapshot,null);
  history.archive(readJson(FILES.diagnosis, null),snapshot);
  history.upgradeFigures(snapshot,writeJson,() => storage.currentRows(FILES,readJson,snapshot));
  const srv = http.createServer(handleRequest);
  return new Promise((resolve, reject) => {
    srv.on("error", reject);
    srv.listen(port ?? PORT, host || HOST, () => resolve(srv));
  });
}

if (require.main === module) {
  startServer(PORT, HOST).then(() => {
    console.log("==================================================");
    console.log("  投放利润看板 · 本地 Agent 接口服务已启动");
    console.log("==================================================");
    console.log(`  监听地址：http://${HOST}:${PORT}  （仅本机可访问）`);
    console.log(`  数据目录：${DATA_DIR}`);
    console.log(`  令牌鉴权：${TOKEN ? "已开启" : "未开启（本机免密）"}`);
    console.log("  接入文档：bridge/AGENT_API.md");
    console.log("  停止方式：按 Ctrl + C 或直接关闭此窗口");
    console.log("==================================================");
  }).catch((e) => {
    if (e && e.code === "EADDRINUSE") {
      console.error(`[启动失败] 端口 ${PORT} 已被占用（可能已启动过一个本地接口窗口）。`);
    } else {
      console.error("[启动失败]", e);
    }
    process.exit(1);
  });
}

module.exports = { startServer, handleRequest, FILES, DATA_DIR };
