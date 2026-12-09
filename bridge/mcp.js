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

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const VALID_CATS = new Set(["stop", "adjust", "minor", "watch", "scale", "ignore"]);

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
        agent: { type: "string", description: "来源名称，如 Codex / WorkBuddy" },
        presetId: { type: "string", description: "本次参考的预设方案 ID" },
        summary: { type: "string", description: "本次整体盘面总结（2~4 句话）" },
        items: {
          type: "array",
          description: "逐链接诊断列表",
          items: {
            type: "object",
            required: ["linkId", "category", "reason", "action"],
            properties: {
              linkId: { type: "string" },
              category: { type: "string", enum: ["stop", "adjust", "minor", "watch", "scale", "ignore"] },
              urgency: { type: "number", description: "紧急度 1~5，5最紧急" },
              reason: { type: "string", description: "结合数据和历史调整记录的判断依据" },
              action: { type: "string", description: "建议执行的具体动作" },
              risk: { type: "string", description: "可选：注意事项或风险提示" },
              suggestedPlan: {
                type: "object",
                description: "可选：用于一键预填「调整计划」的结构化建议",
                properties: {
                  plan: { type: "string" },
                  item: { type: "string" },
                  before: { type: "string" },
                  after: { type: "string" },
                  reason: { type: "string" },
                  next: { type: "string" }
                }
              }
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
    description: "将建议执行的投放调整动作推送回看板待确认队列，由用户在看板内一键审核加入「调整计划」。",
    inputSchema: {
      type: "object",
      required: ["planSuggestions"],
      properties: {
        agent: { type: "string" },
        title: { type: "string" },
        note: { type: "string" },
        planSuggestions: {
          type: "array",
          items: {
            type: "object",
            required: ["linkId"],
            properties: {
              linkId: { type: "string" },
              platform: { type: "string" },
              shop: { type: "string" },
              title: { type: "string" },
              plan: { type: "string" },
              item: { type: "string" },
              before: { type: "string" },
              after: { type: "string" },
              reason: { type: "string" },
              next: { type: "string" }
            }
          }
        }
      }
    }
  }
];

function callTool(name, args) {
  args = args || {};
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
    return Object.assign({}, snap, { totalDigests: (snap.digests || []).length, matchedDigests: matched, digests });
  }
  if (name === "get_link_rows") {
    const box = readJson(FILES.rows, null);
    if (!box || !Array.isArray(box.rows)) return { error: "暂无原始明细行数据。" };
    let rows = box.rows;
    if (args.linkId) {
      const id = String(args.linkId).trim().toLowerCase();
      rows = rows.filter((r) => String(r["店铺款式编码"] || "").trim().toLowerCase() === id);
    }
    if (args.shop) {
      const s = String(args.shop).toLowerCase();
      rows = rows.filter((r) => String(r["店铺名称"] || "").toLowerCase().includes(s));
    }
    if (args.from) rows = rows.filter((r) => String(r["日期"] || "").slice(0, 10) >= String(args.from));
    if (args.to) rows = rows.filter((r) => String(r["日期"] || "").slice(0, 10) <= String(args.to));
    const limit = Math.max(1, Math.min(2000, Number(args.limit) || 200));
    return { syncedAt: box.syncedAt, total: rows.length, returned: Math.min(rows.length, limit), rows: rows.slice(0, limit) };
  }
  if (name === "get_presets_and_habits") {
    const p = readJson(FILES.presets, null);
    if (!p) return { error: "尚未同步预设方案与习惯档案。" };
    return p;
  }
  if (name === "push_diagnosis") {
    if (!Array.isArray(args.items) || !args.items.length) return { error: "items 不能为空" };
    const items = args.items.map((it) => {
      if (!it || !it.linkId) return null;
      const cat = VALID_CATS.has(String(it.category || "").toLowerCase()) ? String(it.category).toLowerCase() : "watch";
      return {
        linkId: String(it.linkId).trim(),
        category: cat,
        urgency: Math.max(1, Math.min(5, Number(it.urgency) || 3)),
        reason: String(it.reason || "").trim(),
        action: String(it.action || "").trim(),
        risk: String(it.risk || "").trim(),
        suggestedPlan: it.suggestedPlan || undefined
      };
    }).filter(Boolean);
    const now = Date.now();
    const record = {
      id: "diag_" + now + "_" + Math.random().toString(36).slice(2, 6),
      at: now,
      atIso: new Date(now).toISOString(),
      source: "external_agent",
      agent: String(args.agent || "MCP Agent").trim(),
      presetId: String(args.presetId || "").trim(),
      summary: String(args.summary || "").trim(),
      items
    };
    writeJson(FILES.diagnosis, record);
    return { ok: true, id: record.id, count: items.length, msg: "诊断结果已写入，切回 Edge 看板即可查看渲染后的分类卡片。" };
  }
  if (name === "push_rule_proposals" || name === "push_plan_suggestions") {
    const now = Date.now();
    const prop = {
      id: "prop_" + now + "_" + Math.random().toString(36).slice(2, 6),
      at: now,
      atIso: new Date(now).toISOString(),
      status: "pending",
      agent: String(args.agent || "MCP Agent").trim(),
      title: String(args.title || (name === "push_rule_proposals" ? "规则与操盘习惯优化建议" : "待确认调整计划提议")).trim(),
      note: String(args.note || "").trim(),
      ruleUpdates: name === "push_rule_proposals" ? (args.ruleUpdates || null) : null,
      planSuggestions: name === "push_plan_suggestions" ? (Array.isArray(args.planSuggestions) ? args.planSuggestions : []) : []
    };
    const old = readJson(FILES.proposals, []);
    writeJson(FILES.proposals, [prop].concat(Array.isArray(old) ? old : []).slice(0, 30));
    return { ok: true, id: prop.id, msg: "建议单已推回看板，等待用户在看板内审核确认。" };
  }
  return { error: "未知工具：" + name };
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  let req;
  try { req = JSON.parse(s); } catch (_) { return; }
  const id = req.id;
  const method = req.method;
  if (method === "notifications/initialized") return;
  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "adledger-board-bridge", version: "1.0.0" }
      }
    });
  }
  if (method === "tools/list") {
    return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  }
  if (method === "tools/call") {
    const p = req.params || {};
    const out = callTool(p.name, p.arguments || {});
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
});
