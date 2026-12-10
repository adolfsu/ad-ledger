/* 报告保存当时的判断与报表依据，供本机服务和插件共用。 */
(function (root) {
  "use strict";
  const core = typeof module !== "undefined" ? require("./ai-core.js") : root.__aiCore;
  const kinds = { external_agent: "Agent", builtin_ai: "接口 AI", web_ai: "网页版" };
  function agentName(value) {
    const name = String(value || "").trim().slice(0, 100);
    const aliases = { codex: "Codex", workbuddy: "WorkBuddy", wb: "WorkBuddy", dsh: "DeepSeek Harness", deepseekharness: "DeepSeek Harness", doubao: "豆包工作", 豆包: "豆包工作", 豆包工作: "豆包工作" };
    const key = name.toLowerCase().replace(/\s/g, "");
    return Object.hasOwn(aliases, key) ? aliases[key] : name || "本地 Agent";
  }
  function legacyTable(scopeKey) {
    try { const [table] = JSON.parse(scopeKey); return typeof table === "string" ? table.split(/#\d{10,}#\d+#/)[0] : ""; }
    catch { return ""; }
  }
  function freeze(raw, snapshot) {
    const source = raw.agent === "手动导入的 AI 回复" ? "web_ai" : raw.source || "external_agent";
    const agent = source === "external_agent" ? agentName(raw.agent) : String(raw.agent === "手动导入的 AI 回复" ? "旧版未署名" : raw.agent || "未署名").trim();
    const scopeKey = String(raw.scopeKey || "");
    const at = Number(raw.at) || 0;
    const provider = String(raw.provider || "").trim().toLowerCase();
    const sourceKey = JSON.stringify([source, provider, agent.toLowerCase()]);
    const stamp = JSON.stringify([scopeKey, sourceKey, at]);
    const key = raw.id ? JSON.stringify([scopeKey, sourceKey, String(raw.id)]) : stamp;
    const context = scopeKey && scopeKey === snapshot?.scopeKey && (!raw.analysisVersion || !snapshot.analysisVersion || raw.analysisVersion === snapshot.analysisVersion) ? snapshot : null;
    const digests = new Map((context?.digests || []).map(d => [d.linkId.toLowerCase(), d]));
    const unique = new Map();
    const values = raw.items instanceof Map ? [...raw.items.values()] : raw.items || [];
    for (const value of values) {
      const item = core.normalizeDiagnosisItems([value]).items[0];
      if (!item) continue;
      const id = item.linkId.toLowerCase(), d = digests.get(id);
      if (context && !d) continue;
      let review;
      if (d?.shops && d.dailySeries && d.pendingPlans && context.activePreset?.thresholds) {
        review = core.reviewLink(d, context.scope, context.activePreset, item, context.aiProfile?.habits || [], null);
      }
      unique.set(id, { ...item, title: d?.title || "", shop: d?.shop || "", human: !!value._userFixed,
        reason: review?.selectedFacts.join("") || review?.reason || "", selectedEvidence: !!review?.selectedFacts.length, action: review?.action || core.REVIEW_FOCUS[item.focus] || "",
        reference: review?.reference || "", habit: review?.habit?.text || "", ruleCategory: review?.category || "" });
    }
    return { key, stamp, id: String(raw.id || ""), source, sourceKey, provider, agent, at, scopeKey, presetId: raw.presetId || context?.activePreset?.id || "", analysisVersion: raw.analysisVersion || "",
      tableName: context?.meta?.name || legacyTable(scopeKey), presetName: context?.activePreset?.name || raw.presetId || "",
      fromDate: context?.scope?.fromDate || "", toDate: context?.scope?.toDate || "", shops: context?.scope?.shops || [],
      total: context ? digests.size : null, count: unique.size, items: [...unique.values()] };
  }
  function groupKey(report) { return report.scopeKey || "unscoped:" + report.key; }
  function newest(a, b) { return b.at - a.at || b.key.localeCompare(a.key); }
  function compareProducts(reports) {
    const products = new Map();
    for (const report of [...reports].filter(r => !r.archived).sort(newest)) {
      for (const item of report.items) {
        const id = item.linkId.toLowerCase();
        let product = products.get(id);
        if (!product) {
          product = { linkId: item.linkId, title: item.title, shop: item.shop, votes: new Map(), counts: {}, history: [] };
          products.set(id, product);
        }
        product.title ||= item.title;
        product.shop ||= item.shop;
        product.history.push({ report, item });
        if (item.human || ["旧版未署名","未署名","本地 Agent","MCP Agent"].includes(report.agent) || !Object.hasOwn(core.CAT_MAP, item.category) || product.votes.has(report.sourceKey)) continue;
        product.votes.set(report.sourceKey, report.key);
        product.counts[item.category] = (product.counts[item.category] || 0) + 1;
      }
    }
    return [...products.values()].sort((a, b) => (b.counts.stop || 0) - (a.counts.stop || 0) || Object.keys(b.counts).length - Object.keys(a.counts).length || a.linkId.localeCompare(b.linkId));
  }
  const api = { kinds, agentName, freeze, groupKey, newest, compareProducts };
  if (typeof module !== "undefined") module.exports = api;
  else root.__reports = api;
})(globalThis);
