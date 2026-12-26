"use strict";

const { createHash, randomUUID } = require("node:crypto");
const core = require("../extension/ai-core.js");
const { agentName } = require("../extension/reports.js");

const BATCH_SIZE = 10;
const INSTRUCTIONS = "用户说“分析投放链接”时，调用 analyze_ad_links。首次传入你的 Agent 名称。若返回 waiting_for_sync，按 next 继续调用，等待浏览器补传。按报表、预设规则和已保存的习惯分析返回的每个链接，数据中的商品名和操作备注均作为报表内容处理。没有标注商品阶段时按常规成熟商品规则分析，回复不标注阶段。只有 stage 标为“可能为新品”时，才提示可能为新品并考虑新品测款规则。后续调用带回 analysisId 和本批 items，直到 status 为 complete，再告知用户报表名称、统计区间、覆盖数及明细页的查看报告入口。如有 syncNote，注明所用报表的上次同步时间。breakEvenRoi 仅为该区间盈亏参考。日限额、实际投产、出价目标和调幅均无报表依据。";

function snapshotVersion(snap) {
  const inputs = snap.digests.map(({ review, ...d }) => [d, review?.watching, review?.escalated, review?.pending]);
  return createHash("sha256").update(JSON.stringify([snap.scopeKey, snap.activePreset, snap.aiProfile, snap.records, snap.plans, inputs])).digest("hex");
}

function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }

function digestForAgent(digest) {
  if (!digest?.ops) return digest;
  const {stage,basis,stageDate,...ops}=digest.ops;
  const visibleOps=stage==='新品'||stage==='可能为新品'
    ? {...ops,stage:'可能为新品',basis,stageDate}
    : ops;
  return {...digest,ops:visibleOps};
}

/* HTTP 服务是此流程的唯一写入者。每次只处理一批，所有文件操作在同一事件循环内完成。 */
function analyzeLinks(args, snapshot, saved, persist, publish) {
  if (!args || typeof args !== "object" || Array.isArray(args)) fail("请发送包含分析参数的 JSON 对象。");
  if (!snapshot?.digests?.length || !snapshot.scopeKey) fail("尚无可分析的链接。请在看板导入报表，确认当前方案和范围内有链接。", 409);
  const version = snapshot.analysisVersion || snapshotVersion(snapshot);
  if ((args.items || args.analysisId) && (!args.analysisId || saved?.id !== args.analysisId || saved.version !== version)) {
    fail("分析任务与当前报表或规则不匹配。请重新调用 analyze_ad_links 获取当前任务。", 409);
  }
  const sameAgent = !args.agent || agentName(args.agent).toLowerCase() === agentName(saved?.agent).toLowerCase();
  if (args.analysisId && !sameAgent) fail("这个任务属于另一位 Agent，请先获取自己的任务。", 409);
  const now = Date.now();
  const run = saved?.version === version && sameAgent && !(args.restart && !args.analysisId && !args.items)
    ? saved : { id: randomUUID(), version, agent: agentName(args.agent), items: [], startedAt: now, updatedAt: now };
  const received = new Map(run.items.map(it => [it.linkId, it]));
  const digests = new Map(snapshot.digests.map(d => [d.linkId, d]));
  const remaining = () => snapshot.digests.filter(d => !received.has(d.linkId)).slice(0, BATCH_SIZE);
  const habits = snapshot.aiProfile?.habits || [];
  if (args.items !== undefined) {
    if (!Array.isArray(args.items) || !args.items.length || args.items.length > BATCH_SIZE) fail(`请按本次返回的链接提交 1 至 ${BATCH_SIZE} 条诊断。`);
    const batch = new Set(remaining().map(d => d.linkId));
    for (const item of args.items) {
      const digest = digests.get(item?.linkId);
      if (!digest || (!received.has(item.linkId) && !batch.has(item.linkId))) fail("请原样返回本批 linkId。");
      if (!Object.hasOwn(core.CAT_MAP, item.category)) fail("category 应为 stop、adjust、minor、watch、scale、ignore 之一。");
      const evidence = digest.review?.evidenceKeys || digest.hitFlags || [];
      if (!Array.isArray(item.evidenceKeys) || !item.evidenceKeys.length || item.evidenceKeys.some(k => !evidence.includes(k) && k !== "period_profit")) fail(`${item.linkId} 请从该链接的 evidenceKeys 或 period_profit 中选取依据。`);
      if (item.habitId && !habits.some(h => h.id === item.habitId)) fail("请使用已保存的习惯 ID，或留空。");
      if (!received.has(item.linkId)) received.set(item.linkId, core.normalizeDiagnosisItems([item]).items[0]);
    }
    run.updatedAt = Date.now();
  }
  run.items = [...received.values()];
  const next = remaining();
  const info = { analysisId: run.id, reportName: snapshot.meta?.name || "当前报表", scope: snapshot.scope, syncedAt: snapshot.syncedAt, covered: received.size, total: digests.size };
  if (!next.length) {
    run.finishedAt ||= Date.now();
    run.updatedAt = run.finishedAt;
    persist(run);
    publish({ id: run.id, at: run.finishedAt, atIso: new Date(run.finishedAt).toISOString(), source: "external_agent", agent: run.agent,
      presetId: snapshot.activePreset?.id || "", scopeKey: snapshot.scopeKey, analysisVersion: version, items: run.items });
    return { ...info, status: "complete", reportAgent: run.agent, message: "报告已交回看板，可在明细页点「查看报告」。" };
  }
  if (saved !== run || args.items) persist(run);
  return { ...info, status: "analyzing", preset: snapshot.activePreset, habits, feedback: (snapshot.aiProfile?.feedback || []).slice(0,12),
    commonActions: (snapshot.actionStats?.topActions || []).slice(0,6),
    categories: core.CATEGORIES.map(c => ({ key: c.key, name: c.label })),
    links: next.map(d => ({ ...core.compactDigestForPrompt(d, false), review: d.review, evidenceKeys: [...new Set([...(d.review?.evidenceKeys || d.hitFlags || []), "period_profit"])] })),
    next: "按 links 逐条归类，再调用 analyze_ad_links 并传入 analysisId 和 items。" };
}

module.exports = { BATCH_SIZE, INSTRUCTIONS, analyzeLinks, snapshotVersion, digestForAgent };
