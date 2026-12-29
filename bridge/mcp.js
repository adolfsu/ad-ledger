#!/usr/bin/env node
/* 投放利润看板 · 零依赖 stdio MCP Server
 *
 * 用途：
 *   可将本脚本直接挂载到 Codex / WorkBuddy / Claude Desktop 等支持 MCP 的本地 Agent，
 *   无需额外安装任何 npm 包，即可直接读取看板数据、三本档案，并将分析结果与规则建议推回看板。
 *
 * 与 bridge/server.js 共享同一目录 bridge/data/，双方读写完全互通。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { setTimeout: delay } = require("node:timers/promises");
const { INSTRUCTIONS, digestForAgent } = require("./analysis.js");
const { CLIENTS } = require("./clients.js");
const storage = require("./storage.js");

const { dataDir: DATA_DIR, port, token, installedTarget } = require("./settings.js");
const { normalizeDiagnosisItems, normalizePlanSuggestions } = require("../extension/ai-core.js");

const FILES = {
  snapshot: path.join(DATA_DIR, "snapshot.json"),
  rows: path.join(DATA_DIR, "rows.json"),
  presets: path.join(DATA_DIR, "presets.json"),
  diagnosis: path.join(DATA_DIR, "diagnosis.json"),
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

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

const TOOLS = [
  {
    name: "analyze_ad_links", title: "分析投放链接",
    description: INSTRUCTIONS,
    inputSchema: { type: "object", properties: {
      agent: { type: "string", description: "本次使用的 Agent 名称" },
      analysisId: { type: "string", description: "交回本批时原样填写" },
      restart: { type: "boolean", description: "仅在用户明确要求重新分析时随首次调用传 true" },
      items: { type: "array", maxItems: 10, items: { type: "object", required: ["linkId","category","evidenceKeys"], properties: {
        linkId: { type:"string" }, category: { type:"string", enum:["stop","adjust","minor","watch","scale","ignore"] },
        evidenceKeys: { type:"array", items:{type:"string"} }, urgency:{type:"integer",minimum:1,maximum:5},
        focus:{type:"string",enum:["sales_ad","adjustment","stability","observe"]}, habitId:{type:"string"}
      } } }
    } }, annotations: { destructiveHint: false, openWorldHint: false }
  },
  {
    name: "get_promotion_summary", description: "读取最近一次手动推送的逐日平台归因摘要，按平台分开计算 ROAS，禁止重复扣减推广费",
    inputSchema: {type:"object",properties:{}}, annotations:{readOnlyHint:true}
  },
  {
    name: "get_board_snapshot",
    description: "读取投放利润看板最新的每链接体检摘要、命中规则标签、当前预设分析方案、个人操盘习惯本、纠偏反馈日志、实战画像以及调整记录与计划。",
    inputSchema: {
      type: "object",
      properties: {
        shop: { type: "string", description: "可选：按店铺名称关键词过滤" },
        flag: { type: "string", description: "可选：按命中规则标记过滤（consec_loss / big_loss_1d / big_loss_3d / big_loss_7d / good_profit_stable / fake_high_profit / unstable_sales）" },
        localCategory: { type: "string", description: "可选：按本地初筛分类过滤（stop / adjust / minor / watch / scale / ignore）" },
        minAd: { type: "number", description: "可选：最低推广费用过滤" },
        limit: { type: "number", description: "可选：最多返回链接条数" }
      }
    }
  },
  {
    name: "get_link_rows",
    description: "按链接ID、店铺或日期区间查询投放利润看板中的原始逐日利润明细行。",
    inputSchema: {
      type: "object",
      properties: {
        linkId: { type: "string", description: "链接 ID（店铺款式编码）" },
        shop: { type: "string", description: "店铺名称关键词" },
        from: { type: "string", description: "开始日期 YYYY-MM-DD" },
        batchId: { type: "string", description: "快照的同步批次，用于确认读取同一份明细" },
        to: { type: "string", description: "结束日期 YYYY-MM-DD" },
        limit: { type: "number", description: "最多返回行数，默认 200，上限 2000" }
      }
    }
  },
  {
    name: "get_presets_and_habits",
    description: "读取用户在投放利润看板中配置的全部预设分析方案、硬标准阈值、个人操盘习惯本、历史纠偏日志以及自动统计的实战画像。",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "push_diagnosis",
    description: "将分析完成的链接分类诊断卡片推送回 Edge/Chrome 投放利润看板的「🤖 AI 诊断」页面直接渲染。",
    inputSchema: {
      type: "object",
      required: ["items"],
      properties: {
        id: { type: "string", description: "可选，同一份报告重试时沿用原 ID" },
        agent: { type: "string", description: "来源名称，如 Codex / WorkBuddy" },
        presetId: { type: "string", description: "本次参考的预设方案 ID" },
        scopeKey: { type: "string", description: "原样返回 get_board_snapshot 的 scopeKey，看板据此匹配当前报表和方案" },
        analysisVersion: { type: "string", description: "原样返回快照的 analysisVersion，用于核对分析依据" },
        items: {
          type: "array",
          description: "逐链接诊断列表",
          items: {
            type: "object",
            required: ["linkId", "category"],
            properties: {
              linkId: { type: "string" },
              category: { type: "string", enum: ["stop", "adjust", "minor", "watch", "scale", "ignore"] },
              urgency: { type: "number", description: "紧急度 1~5，5最紧急" },
              evidenceKeys: { type: "array", items: { type: "string" }, description: "从该链接 review.evidenceKeys 中选择支撑判断的报表证据" },
              focus: { type: "string", enum: ["sales_ad", "adjustment", "stability", "observe"] },
              habitId: { type: "string", description: "实际影响判断的已有习惯 ID，无匹配时留空" }
            }
          }
        }
      }
    }
  },
  {
    name: "push_rule_proposals",
    description: "将复盘讨论得出的「阈值微调 / 新增或编辑个人操盘习惯」建议单推送回看板，不会直接覆盖用户设置，需用户在看板里勾选确认后生效。",
    inputSchema: {
      type: "object",
      required: ["ruleUpdates"],
      properties: {
        agent: { type: "string", description: "来源名称，如 Codex / WorkBuddy" },
        title: { type: "string", description: "建议单标题" },
        note: { type: "string", description: "本次优化说明" },
        ruleUpdates: {
          type: "object",
          properties: {
            presetId: { type: "string", description: "目标预设 ID，留空则作用于当前生效预设" },
            thresholdsPatch: { type: "object", description: "需修改的阈值字段，如 { bigLoss1d: 40, goodProfitRate: 28 }" },
            customPromptAppend: { type: "string", description: "建议追加到自定义规则的一段话" },
            addHabits: { type: "array", items: { type: "string" }, description: "建议新增的个人操盘习惯条文" },
            removeHabitIds: { type: "array", items: { type: "string" }, description: "建议移除的旧习惯 ID" }
          }
        }
      }
    }
  },
  {
    name: "push_plan_suggestions",
    description: "将需要跟进的链接推回看板。看板按当前报表生成核查待办，用户可批量加入清单。",
    inputSchema: {
      type: "object",
      required: ["planSuggestions"],
      properties: {
        agent: { type: "string" },
        title: { type: "string" },
        note: { type: "string" },
        scopeKey: { type: "string", description: "原样返回本次分析快照的 scopeKey" },
        planSuggestions: {
          type: "array",
          items: {
            type: "object",
            required: ["linkId"],
            properties: {
              linkId: { type: "string" }
            }
          }
        }
      }
    }
  }
];

async function analyzeCurrent(args) {
  // 部分桌面客户端会给可选参数补空值。首次取数没有任务 ID 和诊断条目。
  if (!args.analysisId && (args.items === null || (Array.isArray(args.items) && args.items.length === 0))) {
    const { items, analysisId, ...initial } = args;
    args = initial;
  }
  const base = `http://127.0.0.1:${port}`;
  const headers = { "Content-Type": "application/json" };
  if (token) headers["X-Bridge-Token"] = token;
  const health = async () => {
    const res = await fetch(base + "/api/health", { headers, signal: AbortSignal.timeout(3000) });
    const h = await res.json();
    if (!res.ok || h.app !== "adledger-bridge" || path.relative(DATA_DIR, String(h.dataDir || "")) !== "") throw Error("本机端口与看板工具使用的数据目录不匹配，请检查连接包配置。");
    return h;
  };
  let h;
  try { h = await health(); } catch (e) {
    if (e.cause?.code !== "ECONNREFUSED") throw e;
    if (!installedTarget || !require("./windows.js").wakeInstalledBridge()) throw Error("本机接口离线。请运行连接包的「启用本机Agent.cmd」或启动 bridge/server.js。");
    for (let i = 0; i < 15 && !h; i++) { await delay(300); try { h = await health(); } catch (err) { if (err.cause?.code !== "ECONNREFUSED") throw err; } }
    if (!h) throw Error("本机接口尚未启动，请运行「启用本机Agent.cmd」查看状态。");
  }
  if (h.version && !h.reportHistory) throw Error("本机看板服务需要升级才能保存各来源的报告。请按看板「使用说明」的当前 Agent 指令更新原连接包并升级服务。");
  // 浏览器后台每分钟补传。分次等待以适应客户端的单次工具超时。
  const retryUntil = (h.startedAt || 0) + 75000;
  const waitUntil = Math.min(Date.now() + 20000, retryUntil);
  const awaitingUpload = () => !args.analysisId && Number(h.lastSyncAt || 0) < h.startedAt;
  while (awaitingUpload() && Date.now() < waitUntil) {
    await delay(1000);
    h = await health();
  }
  if (awaitingUpload() && Date.now() < retryUntil) {
    return { status: "waiting_for_sync", next: "本机服务刚启动，正在等待浏览器自动补传。请用相同参数再次调用 analyze_ad_links，继续本次任务。" };
  }
  const res = await fetch(base + "/api/analysis", { method: "POST", headers, body: JSON.stringify(args), signal: AbortSignal.timeout(15000) });
  const result = await res.json();
  if (!res.ok) throw Error(result.msg || `看板返回 HTTP ${res.status}`);
  if (h.lastSyncAt && h.lastSyncAt < h.startedAt) result.syncNote = "本次使用上次已同步的报表，请向用户说明同步时间。";
  return result;
}

async function callTool(name, args) {
  args = args || {};
  if (name === "analyze_ad_links") return analyzeCurrent(args);
  if(name==="get_promotion_summary") return readJson(path.join(DATA_DIR,"promotion.json"),{syncedAt:null,rows:[]});
  if (name === "get_board_snapshot") {
    const snap = readJson(FILES.snapshot, null);
    if (!snap) return { error: "尚未收到看板数据。请先运行「启动本地AI接口.bat」，并在 Edge 看板「🤖 AI 诊断 → 🔌 本地接口」点一次「立即推送」。" };
    let digests = Array.isArray(snap.digests) ? snap.digests : [];
    if (args.shop) {
      const q = String(args.shop).toLowerCase();
      digests = digests.filter((d) => String(d.shop || "").toLowerCase().includes(q));
    }
    if (args.flag) digests = digests.filter((d) => Array.isArray(d.hitFlags) && d.hitFlags.includes(String(args.flag)));
    if (args.localCategory) digests = digests.filter((d) => d.localCategory === String(args.localCategory));
    if (Number(args.minAd) > 0) digests = digests.filter((d) => Number(d.totalAd || 0) >= Number(args.minAd));
    const matched = digests.length;
    if (Number(args.limit) > 0) digests = digests.slice(0, Number(args.limit));
    return Object.assign({}, snap, { totalDigests: (snap.digests || []).length, matchedDigests: matched, digests:digests.map(digestForAgent) });
  }
  if (name === "get_link_rows") {
    const box = storage.currentRows(FILES,readJson);
    if (!box || !Array.isArray(box.rows)) return { error: "暂无原始明细行数据。" };
    if(args.batchId && args.batchId!==box.batchId) return {error:"报表已切换，请重新读取快照"};
    let rows = box.rows;
    if (args.linkId) {
      const id = String(args.linkId).trim().toLowerCase();
      const {linkMatch}=require('../extension/operations');
      rows = rows.filter(row=>linkMatch(row,id));
    }
    if (args.shop) {
      const s = String(args.shop).toLowerCase();
      rows = rows.filter((r) => String(r["店铺名称"] || "").toLowerCase().includes(s));
    }
    if (args.from) rows = rows.filter((r) => String(r["日期"] || "").slice(0, 10) >= String(args.from));
    if (args.to) rows = rows.filter((r) => String(r["日期"] || "").slice(0, 10) <= String(args.to));
    const limit = Math.max(1, Math.min(2000, Number(args.limit) || 200));
    return { syncedAt: box.syncedAt, batchId:box.batchId||null, total: rows.length, returned: Math.min(rows.length, limit), rows: rows.slice(0, limit) };
  }
  if (name === "get_presets_and_habits") {
    const p = readJson(FILES.presets, null);
    if (!p) return { error: "尚未同步预设方案与习惯档案。" };
    return p;
  }
  if (name === "push_diagnosis") {
    if (!Array.isArray(args.items) || !args.items.length) return { error: "items 不能为空" };
    const { items } = normalizeDiagnosisItems(args);
    if (!items.length) return { error: "请提供有效的链接 ID" };
    const now = Date.now();
    const record = {
      id: String(args.id || require("node:crypto").randomUUID()),
      at: now,
      atIso: new Date(now).toISOString(),
      source: "external_agent",
      agent: String(args.agent || "MCP Agent").trim(),
      presetId: String(args.presetId || "").trim(),
      scopeKey: String(args.scopeKey || ""),
      analysisVersion: String(args.analysisVersion || ""),
      summary: String(args.summary || "").trim(),
      items
    };
    const saved = require("./reports.js").publish(record, readJson(FILES.snapshot, null), FILES.diagnosis, writeJson);
    return { ok: true, id: saved.id, count: saved.count, msg: "诊断结果已写入，切回看板即可查看。" };
  }
  if (name === "push_rule_proposals" || name === "push_plan_suggestions") {
    const now = Date.now();
    const planSuggestions = name === "push_plan_suggestions" ? normalizePlanSuggestions(args.planSuggestions) : [];
    if (name === "push_plan_suggestions" && !planSuggestions.length) return { error: "请提供有效的链接 ID" };
    const prop = {
      id: "prop_" + now + "_" + Math.random().toString(36).slice(2, 6),
      at: now,
      atIso: new Date(now).toISOString(),
      status: "pending",
      agent: String(args.agent || "MCP Agent").trim(),
      title: String(args.title || (name === "push_rule_proposals" ? "规则与操盘习惯优化建议" : "待确认调整计划提议")).trim(),
      note: String(args.note || "").trim(),
      ruleUpdates: name === "push_rule_proposals" ? (args.ruleUpdates || null) : null,
      scopeKey: String(args.scopeKey || ""),
      planSuggestions
    };
    await storage.addProposal(FILES.proposals,writeJson,prop);
    return { ok: true, id: prop.id, msg: "建议单已推回看板，等待用户在看板内审核确认。" };
  }
  return { error: "未知工具：" + name };
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function handleLine(line, client, session) {
  const s = line.trim();
  if (!s) return;
  let req;
  try { req = JSON.parse(s); } catch (_) { return; }
  const id = req.id;
  const method = req.method;
  if (method === "notifications/initialized") return;
  if (method === "initialize") {
    session.codex = /codex/i.test(String(req.params?.clientInfo?.name || ""));
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {}, prompts: {} }, instructions: INSTRUCTIONS,
        serverInfo: { name: "adledger-board-bridge", version: "1.2.0" }
      }
    });
  }
  if (method === "tools/list") {
    return send({ jsonrpc: "2.0", id, result: { tools: client ? TOOLS.filter(t => ["analyze_ad_links","get_promotion_summary"].includes(t.name)) : TOOLS } });
  }
  if (method === "prompts/list") return send({ jsonrpc:"2.0", id, result:{prompts:[{name:"analyze_ad_links",description:"分析投放链接并交回看板"}]} });
  if (method === "prompts/get" && req.params?.name === "analyze_ad_links") return send({ jsonrpc:"2.0", id, result:{messages:[{role:"user",content:{type:"text",text:"分析投放链接，把报告放回看板。"}}]} });
  if (method === "tools/call") {
    const p = req.params || {};
    let out;
    try {
      if (client && !["analyze_ad_links","get_promotion_summary"].includes(p.name)) throw Error("此连接提供「分析投放链接」工具");
      const args = client ? { ...p.arguments, agent: CLIENTS[client] } : session.codex && ["analyze_ad_links", "push_diagnosis"].includes(p.name)
        ? { ...p.arguments, agent: "Codex" } : p.arguments;
      out = await callTool(p.name, args || {});
    }
    catch (err) { out = { error: err.message }; }
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        isError: !!out.error
      }
    });
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found: " + method } });
  }
}

function serve(client) {
  if (client && !Object.hasOwn(CLIENTS, client)) throw Error("未知的看板工作模式");
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const session = {};
  rl.on("line", line => handleLine(line, client, session));
}

if (require.main === module) serve(process.argv.find(arg => arg.startsWith("--client="))?.slice(9));
module.exports = { serve };
