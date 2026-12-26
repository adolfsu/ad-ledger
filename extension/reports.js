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
  function scopeParts(key) {
    try { const parts = JSON.parse(key); return Array.isArray(parts) ? parts : []; }
    catch { return []; }
  }
  function legacyTable(scopeKey) {
    const [table] = scopeParts(scopeKey);
    return typeof table === "string" ? table.split(/#\d{10,}#\d+#/)[0] : "";
  }
  function reportShops(report) {
    if (Array.isArray(report.shops) && report.shops.length) return report.shops;
    // 旧缓存在切换报表后可能只剩范围标记，其中仍保存了诊断时选择的店铺。
    const shops = scopeParts(report.scopeKey)[4];
    return Array.isArray(shops) && shops.every(shop => typeof shop === "string") ? shops : [];
  }
  const linkKey = id => String(id ?? "").trim().toLowerCase();
  function tableFingerprint(meta, rows) {
    if (!rows?.length) return "empty";
    const identity = row => row ? row["日期"] + "|" + row["店铺款式编码"] : "";
    return [meta?.name,meta?.at,rows.length,identity(rows[0]),identity(rows.at(-1))].join("#");
  }
  function figures(d, scope) {
    if (!scope?.fromDate || !scope.toDate || !d || ![d.totalAmount,d.totalAd,d.totalProfit].every(Number.isFinite)) return null;
    return { fromDate:scope.fromDate, toDate:scope.toDate, windowDays:scope.windowDays, reportDays:scope.reportDays, shops:d.shops || [],
      totalAmount:d.totalAmount, totalAd:d.totalAd, totalProfit:d.totalProfit, profitRate:d.profitRate, roi:d.roi,
      profit1d:d.lastDataDate === scope.toDate ? d.profit1d : null, profit3d:d.covers3d ? d.profit3d : null, profit7d:d.covers7d ? d.profit7d : null,
      daily:(d.dailySeries || []).filter(day => day.date).map(day => day.hasRow ? {date:day.date,amt:day.amt,ad:day.ad,prof:day.prof,pr:day.pr} : {date:day.date}) };
  }
  // 同一张原表在多个来源之间共用区间汇总。查看经营数据时也纳入没有推广费或未达诊断门槛的链接。
  function tableLookup(rows, fingerprint, tableName) {
    const scopes = new Map();
    function period(shops = [], days = 7) {
      const key = JSON.stringify([[...shops].sort(), days]);
      if (scopes.has(key)) return scopes.get(key);
      const {scope,digests} = core.buildLinkDigests(rows, [], [], {shops,days,preset:{includeNoAd:true}});
      const byId = new Map(), products=new Map();
      for(const d of digests){
        const data=figures(d,scope);
        byId.set(linkKey(d.linkId),data);
        byId.set(d.productKey,data);
        products.set(d.productKey,d);
      }
      const ids = new Map(), wanted = new Set(shops);
      for (const row of rows) {
        const id = row["店铺款式编码"];
        if (id && (!wanted.size || wanted.has(row["店铺名称"] || ""))) ids.set(linkKey(id), String(id).trim());
      }
      for(const d of digests){
        if(d.linkId!==d.code) ids.delete(linkKey(d.code));
        ids.set(d.productKey,d.code);
        ids.set(linkKey(d.linkId),d.code);
      }
      const data = {scope,byId,ids,shops,tableName,products};
      if (scopes.size >= 6) scopes.delete(scopes.keys().next().value);
      scopes.set(key,data); return data;
    }
    function original(report) {
      const parts = scopeParts(report.scopeKey);
      if (parts[0] !== fingerprint || !Number.isInteger(parts[3]) || parts[3] < 0 || !Array.isArray(parts[4])) return null;
      const data = period(parts[4],parts[3]);
      if ((report.fromDate && report.fromDate !== data.scope.fromDate) || (report.toDate && report.toDate !== data.scope.toDate)) return null;
      return data.byId;
    }
    return {period, original};
  }
  function identity(raw) {
    const source = raw.agent === "手动导入的 AI 回复" ? "web_ai" : raw.source || "external_agent";
    const agent = source === "external_agent" ? agentName(raw.agent) : String(raw.agent === "手动导入的 AI 回复" ? "旧版未署名" : raw.agent || "未署名").trim();
    const scopeKey = String(raw.scopeKey || "");
    const at = Number(raw.at) || 0;
    const provider = String(raw.provider || "").trim().toLowerCase();
    const sourceKey = JSON.stringify([source, provider, raw.modelId||agent.toLowerCase()]);
    const stamp = JSON.stringify([scopeKey, sourceKey, at]);
    const key = raw.id ? JSON.stringify([scopeKey, sourceKey, String(raw.id)]) : stamp;
    return {key,stamp,id:String(raw.id || ""),source,sourceKey,provider,agent,at,scopeKey};
  }
  function freeze(raw, snapshot) {
    const {key,stamp,id,source,sourceKey,provider,agent,at,scopeKey} = identity(raw);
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
      unique.set(id, { ...item, productKey:d?.productKey,code:d?.code||item.linkId, title: d?.title || "", shop: d?.shop || "", human: !!value._userFixed, figures:figures(d,context?.scope),
        explanation:value.explanation, suggestion:value.suggestion, followup:value.followup, citations:value.citations,
        stage:d?.ops?.stage==='新品'?'可能为新品':'', coverage:d?.ops?.periods?.[7]?.valid,
        reason: review?.selectedFacts.join("") || review?.reason || "", selectedEvidence: !!review?.selectedFacts.length, action: review?.action || core.REVIEW_FOCUS[item.focus] || "",
        reference: review?.reference || "", habit: review?.habit?.text || "", ruleCategory: review?.category || "" });
    }
    return { key, stamp, id, source, sourceKey, provider, agent, at, scopeKey, presetId: raw.presetId || context?.activePreset?.id || "", analysisVersion: raw.analysisVersion || "",
      tableName: context?.meta?.name || legacyTable(scopeKey), presetName: context?.activePreset?.name || raw.presetId || "",
      fromDate: context?.scope?.fromDate || "", toDate: context?.scope?.toDate || "", shops: context?.scope?.shops || reportShops(raw),
      total: context ? digests.size : null, count: unique.size, missingIds:context ? [...digests].filter(([id])=>!unique.has(id)).map(([,d])=>d.linkId) : [],
      figureCount:[...unique.values()].filter(it => it.figures).length, items: [...unique.values()] };
  }
  function groupKey(report) { return report.runId || report.scopeKey || "unscoped:" + report.key; }
  function newest(a, b) { return b.at - a.at || b.key.localeCompare(a.key); }
  function compareProducts(reports) {
    const products = new Map();
    for (const report of [...reports].filter(r => !r.archived).sort(newest)) {
      for (const item of report.items) {
        const id = item.productKey || JSON.stringify([item.shop||report.scopeKey,item.linkId.toLowerCase()]);
        let product = products.get(id);
        if (!product) {
          product = { key:id, linkId: item.code||item.linkId, productKey:item.productKey, title: item.title, shop: item.shop, votes: new Map(), counts: {}, history: [] };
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
  const api = { kinds, agentName, identity, freeze, groupKey, newest, compareProducts, linkKey, figures, tableLookup, tableFingerprint, reportShops };
  if (typeof module !== "undefined") module.exports = api;
  else root.__reports = api;
})(globalThis);
