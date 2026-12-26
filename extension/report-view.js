/* AI 诊断的报告目录、历史阅读和商品对比。 */
"use strict";
window.createReportView = function ({esc, render, modal, toast, providerLabel, board, tableFingerprint, fmtMoney, canResume, liveProduct = () => null}) {
  const lib = window.__reportLibrary, reports = window.__reports, core = window.__aiCore;
  const catalog = new Map(), bodies = new Map(), loading = new Set(), deletedKeys = new Set(), deletedRemoteKeys = new Set();
  const channel = new BroadcastChannel("adledger-report-library");
  let view = "source", days = 30, source = "", selected = "", group = "", archived = false, keyword = "", readError = "";
  let cardSearch = "", cardCategory = "";
  const allScopes = "all-reported-scopes";
  let products = [];
  let comparisonShops = [], rowSource, fingerprint, lookup, catalogRevision = 0, recoveredRevision = -1;
  let attempted = new Set();
  let liveKey = "";
  const time = at => at ? new Date(at).toLocaleString("zh-CN", {year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false}) : "日期未记录";
  const name = r => [reports.kinds[r.source] || "AI", r.source === "builtin_ai" && r.provider ? r.siteName||providerLabel(r.provider) : "", r.agent].filter(Boolean).join(" · ");
  const range = r => [r.tableName || "报表名未记录", r.fromDate && r.toDate ? `${r.fromDate} 至 ${r.toDate}` : "", r.presetName, (r.shops || []).join("、")].filter(Boolean).join(" · ");
  const option = (value, label, chosen) => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${esc(label)}</option>`;
  const empty = text => `<div class="ai-empty">${esc(text)}</div>`;

  /* ---------- 诊断页公用排版：一行结论、分类方块、诊断卡片网格 ---------- */
  const CAT_SEQ = ["stop", "adjust", "minor", "scale", "watch", "ignore"];
  const catOf = key => Object.hasOwn(core.CAT_MAP, key) ? key : "watch";
  const openRows = new Set(), unfolded = new Set();
  let consFilter = "";
  const money = n => Number.isFinite(n) ? fmtMoney(n) : "—";
  const sign = n => Number.isFinite(n) && n !== 0 ? (n < 0 ? "neg" : "pos") : "";
  const shortTime = at => at ? new Date(at).toLocaleString("zh-CN", {month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hour12:false}) : "日期未记录";
  function thumb(code, shop) {
    const img = board.imgOf ? board.imgOf(code, shop) : "";
    return img ? `<img class="ai-thumb" src="${esc(img)}" loading="lazy" alt="" data-ai-img="${esc(img)}">` : '<div class="ai-thumb-ph">无图</div>';
  }
  function kpis(list) {
    return `<div class="ai-kpis">${list.map(([k, v, c]) => `<div class="ai-kpi"><span>${esc(k)}</span><b class="${c || ""}">${esc(v)}</b></div>`).join("")}</div>`;
  }
  function kpiBlock(d) {
    if (!d) return '<div class="ai-kpis"><div class="ai-kpi"><span>经营数据</span><b>当前报表里没有</b></div></div>';
    return kpis([["近1日", money(d.profit1d), sign(d.profit1d)], [`近${d.windowDays || 7}天`, money(d.totalProfit), sign(d.totalProfit)],
      ["利润率", Number.isFinite(d.profitRate) ? Number(d.profitRate.toFixed(1)) + "%" : "—"], ["投产", Number.isFinite(d.roi) ? d.roi.toFixed(2) : "—"]]);
  }
  /* 一张诊断卡片（沿用原「最近诊断」卡片样式）。诊断最多 3 行、建议最多 2 行，其余点「展开全文」。
     o.thumb / sub / tags / kpis / more / extra / actions 是已转义的 HTML；title / why / todo / risk / note 为纯文本 */
  function card(o) {
    const c = core.CAT_MAP[o.cat] || core.CAT_MAP.watch, open = openRows.has(o.key);
    const expandable = !!(o.more || o.risk) || String(o.why || "").length > 70 || String(o.todo || "").length > 45;
    return `<div class="ai-card cat-${c.key}${open ? " open" : ""}" data-dx-key="${esc(o.key)}"><div class="ai-chd">${o.thumb}<div class="ai-cinfo">` +
      `<div class="ai-ctop"><span class="ai-cbadge c-${c.color}">${esc(c.label)}</span>${o.tags || ""}</div>` +
      `<div class="ai-ctitle" title="${esc(o.title)}">${esc(o.title)}</div><div class="ai-cmeta">${o.sub}</div></div></div>` + o.kpis +
      `<div class="ai-diag"><div class="row"><span class="k">诊断</span><span class="v dx-c3">${esc(o.why || "没有写明原因")}</span></div>` +
      (o.todo ? `<div class="row"><span class="k">建议</span><span class="v act dx-c2">${esc(o.todo)}</span></div>` : "") + "</div>" +
      (expandable ? `<div class="dx-more">${o.risk ? `<div class="ai-diag"><div class="row"><span class="k">注意</span><span class="v risk">${esc(o.risk)}</span></div></div>` : ""}${o.more || ""}</div>` +
        `<button type="button" class="dx-morebtn" data-dx-more aria-expanded="${open}">${open ? "收起 ▴" : "展开全文 ▾"}</button>` : "") +
      (o.extra || "") + `<div class="ai-acts">${o.actions || ""}${o.note ? `<span class="dx-note">${esc(o.note)}</span>` : ""}</div></div>`;
  }
  /* 卡片网格：按 紧急止损 → 继续调整 → 偶有亏损 → 盈利拉升 → 观察中 → 低优先，同类先看紧急度再看亏损 */
  function grid(entries, emptyText) {
    const list = [...entries].sort((a, b) => CAT_SEQ.indexOf(a.cat) - CAT_SEQ.indexOf(b.cat) || (b.urgency || 0) - (a.urgency || 0) || (a.profit ?? 0) - (b.profit ?? 0));
    return list.length ? `<div class="ai-body"><div class="ai-grid">${list.map(e => e.html).join("")}</div></div>` : empty(emptyText);
  }
  /* 分类方块（沿用原来的样子）：[值, 名称, 数量, 净利润或 null, 圆点样式, 提示] */
  function buckets(items, attr, current) {
    return `<div class="ai-buckets">${items.map(([k, label, n, profit, dot, hint]) => `<button type="button" class="ai-bkt${current === k ? " on" : ""}" data-${attr}="${esc(k)}" aria-pressed="${current === k}"${hint ? ` title="${esc(hint)}"` : ""}>` +
      `<div class="bk-top"><span class="bk-dot ${dot}"></span>${esc(label)}</div><div class="bk-n"><span>${n}</span>` +
      (profit == null ? (hint ? `<span class="bk-p">${esc(hint)}</span>` : "") : `<span class="bk-p ${profit >= 0 ? "pos" : "neg"}">${esc(fmtMoney(profit))}</span>`) + "</div></button>").join("")}</div>`;
  }
  function catBuckets(entries, attr, current) {
    const by = {};
    let total = 0;
    for (const e of entries) {
      const p = Number.isFinite(e.profit) ? e.profit : 0;
      (by[e.cat] ??= {n: 0, p: 0}); by[e.cat].n++; by[e.cat].p += p; total += p;
    }
    return buckets([["", "全部", entries.length, total, "all", ""], ...CAT_SEQ.filter(k => by[k]).map(k => [k, core.CAT_MAP[k].short, by[k].n, by[k].p, "ai-c-" + core.CAT_MAP[k].color, core.CAT_MAP[k].desc])], attr, current);
  }
  function searchBar(id, value, placeholder, tip) {
    return `<div class="ai-subbar"><div class="searchbox"><span class="icon">🔍</span><input id="${id}" type="text" aria-label="搜索诊断结果" placeholder="${esc(placeholder)}" value="${esc(value)}"></div>${tip ? `<span>${esc(tip)}</span>` : ""}</div>`;
  }
  /* 一行结论：say 是已转义的 HTML */
  function sumline(say, nums, note) {
    return `<div class="dx-sum"><span class="say">${say}</span>${nums.map(([k, v, c]) => `<span class="k">${esc(k)} <b class="${c || ""}">${esc(v)}</b></span>`).join("")}${note ? `<span class="dx-sumnote">${esc(note)}</span>` : ""}</div>`;
  }
  function verdict(counts, nums, note) {
    const parts = [counts.stop ? `<b class="neg">${counts.stop} 个</b>考虑止损` : "", counts.adjust ? `<b>${counts.adjust} 个</b>继续调整` : ""].filter(Boolean);
    let say = parts.length ? "建议优先处理 " + parts.join("、") : "目前没有需要马上止损或调整的链接";
    if (counts.scale) say += `，<b class="pos">${counts.scale} 个</b>可以考虑拉升`;
    return sumline(say, nums, note);
  }
  /* AI 写的整段总结：默认收起 */
  function aiSummary(text) {
    return text ? `<details class="dx-aisum" id="dxAiSum" data-keep><summary>AI 总结（点开看全文）</summary><p>${esc(text)}</p></details>` : "";
  }
  function moneyNums(entries, days) {
    const y = entries.filter(e => Number.isFinite(e.y)), t = entries.filter(e => Number.isFinite(e.profit));
    const loss = y.reduce((a, e) => a + Math.min(0, e.y), 0), total = t.reduce((a, e) => a + e.profit, 0);
    return [["近1日亏损合计", y.length ? fmtMoney(loss) : "—", loss < 0 ? "neg" : ""], [(days ? `近 ${days} 天` : "区间") + "净利润", t.length ? fmtMoney(total) : "—", sign(total)]];
  }
  const ui = {card, grid, catBuckets, searchBar, verdict, aiSummary, moneyNums, thumb, kpis};

  function remember(meta) {
    if (meta.deleted) {
      catalog.delete(meta.key); bodies.delete(meta.key); deletedKeys.add(meta.key);
      if (meta.remoteKey) deletedRemoteKeys.add(meta.remoteKey);
      return;
    }
    deletedKeys.delete(meta.key);
    catalog.set(meta.key,{...meta,shops:reports.reportShops(meta)});
  }
  async function refresh() {
    const all = await lib.list(); catalog.clear(); deletedKeys.clear(); deletedRemoteKeys.clear(); all.forEach(remember);
    catalogRevision++;
  }
  channel.onmessage = event => { bodies.delete(event.data); refresh().then(render).catch(e => toast(e.message, "err")); };
  async function save(record) {
    if (!record?.key || !Array.isArray(record.items) || !record.items.length) return;
    if (deletedKeys.has(record.key) || (record.remoteKey && deletedRemoteKeys.has(record.remoteKey))) return;
    const {meta, changed, replacedKey} = await lib.save(record);
    if (!meta || meta.deleted) return;
    if (replacedKey) { catalog.delete(replacedKey); bodies.delete(replacedKey); if (selected === replacedKey) selected = meta.key; }
    remember(meta);
    if (changed) { catalogRevision++; bodies.delete(meta.key); channel.postMessage(meta.key); }
    return meta;
  }
  function table() {
    const rows = board.getRows(), id = tableFingerprint();
    if (rows !== rowSource || id !== fingerprint) {
      rowSource = rows; fingerprint = id; lookup = reports.tableLookup(rows,id,board.getTableMeta()?.name); attempted = new Set(); recoveredRevision = -1;
    }
    return lookup;
  }
  function recoverFigures() {
    const originalTable = table();
    if (!rowSource.length || recoveredRevision === catalogRevision) return;
    recoveredRevision = catalogRevision;
    const pending = [...catalog.values()].filter(r => (r.figureCount || 0) < r.count && !attempted.has(r.key));
    if (!pending.length) return;
    pending.forEach(r => attempted.add(r.key));
    setTimeout(async () => {
      let changed = false;
      try {
        for (const r of pending) {
          const data = originalTable.original(r);
          if (!data?.size) continue;
          const meta = await lib.addFigures(r.key,data);
          if (meta) { remember(meta); bodies.delete(meta.key); channel.postMessage(meta.key); changed = true; }
        }
      } catch (e) { toast("补存旧报告经营数据失败：" + e.message, {kind:"err"}); }
      if (changed) render();
    },0);
  }
  function prime(records) {
    const missing = records.filter(r => !bodies.has(r.key));
    const fresh = missing.filter(r => !loading.has(r.key));
    if (fresh.length && !readError) {
      fresh.forEach(r => loading.add(r.key));
      Promise.all(fresh.map(async r => { const items = await lib.items(r.key); bodies.set(r.key, items || []); }))
        .catch(e => { readError = e.message || "读取报告失败"; })
        .finally(() => { fresh.forEach(r => loading.delete(r.key)); render(); });
    }
    return !missing.length;
  }
  function clearUnused(keep) {
    keep.add(liveKey);
    for (const key of bodies.keys()) if (!keep.has(key)) bodies.delete(key);
  }
  function newestFor(scopeKey, valid) {
    return [...catalog.values()].filter(r => !r.archived && !r.runId && r.scopeKey === scopeKey && valid(r)).sort(reports.newest)[0];
  }
  function basisLabel(r) { return range(r) + (r.fromDate ? "" : " · 范围见原报告"); }
  function possibleNew(stage) { return ["新品","可能新品","可能为新品"].includes(stage); }
  function itemPrimary(item) {
    const conclusion=item.explanation || item.reason || "原记录仅保留了分类。";
    const action=item.suggestion || item.action;
    return `<div class="report-opinion-main"><div><b>判断</b><p>${esc(conclusion)}</p></div>${action ? `<div><b>建议</b><p>${esc(action)}</p></div>` : ""}</div>`;
  }
  function itemDetails(item, plain = false) {
    const evidence = (item.evidenceKeys||[]).map(k => core.FLAG_META[k]?.label || ({period_profit:"区间经营利润", after_adjustment:"调整后走势", sales_ad_change:"成交与推广费用变化"})[k]).filter(Boolean);
    const lines = [];
    if(item.explanation && item.reason) lines.push([item.selectedEvidence ? "规则依据" : "报表依据",item.reason]);
    if(item.followup) lines.push(["复查条件",item.followup]);
    if(item.reference) lines.push(["报表参考",item.reference]);
    if(item.habit) lines.push(["引用习惯",item.habit]);
    if(evidence.length && !item.reason) lines.push(["引用证据",evidence.join("、")]);
    if(item.explanation){
      const labels={amt:'扣退额',amount:'扣退额',ad:'推广费',prof:'利润',profit:'利润',gm:'毛利',cost:'成本',delta:'利润变化',grossChange:'毛利变化',adImpact:'推广费贡献',unexplained:'未解释差额',refund:'退款',paid:'付款',shipping:'快递费',bills:'账单费',manual:'人工维护',packing:'包材',residual:'核对差额'};
      for(const [key,fact] of Object.entries(item.citations||{})){
        if(!fact || typeof fact!=='object') continue;
        const label=({period:'统计窗口',change:'两周对比',previous:'前7天',yesterday:'昨日'})[key]||(/^\d+$/.test(key)?'近'+key+'天':key);
        const other=fact.feeImpact?Object.values(fact.feeImpact).reduce((a,b)=>a+b,0):null;
        lines.push([label,[fact.start,fact.end,fact.status,fact.rows!=null?'有效 '+fact.valid+' 天':'',fact.orders!=null?'支付订单 '+fact.orders:'',other!=null?'其他费用贡献 '+fmtMoney(other):'',...Object.entries(fact).filter(([k,v])=>labels[k]&&Number.isFinite(v)).map(([k,v])=>labels[k]+' '+fmtMoney(v))].filter(Boolean).join(' · ')]);
      }
    }
    if (item.ruleCategory && item.ruleCategory !== item.category) lines.push(["方案复核", core.CAT_MAP[item.ruleCategory]?.label]);
    if(!lines.some(([,value])=>value)) return "";
    const facts = `<dl class="report-facts">${lines.filter(pair => pair[1]).map(([k,v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
    return plain ? facts : `<details class="report-evidence"><summary>判断依据与复查条件</summary>${facts}</details>`;
  }
  function badge(category, text) {
    const c = core.CAT_MAP[category] || core.CAT_MAP.watch;
    return `<span class="ai-cbadge c-${c.color}">${esc(text || c.short)}</span>`;
  }
  function summary(data, label, tableName, compact = false) {
    const signed = n => Number.isFinite(n) && n !== 0 ? (n < 0 ? "neg" : "pos") : "";
    const metric = (title,value,cls = "") => `<span class="ai-kpi"><span>${title}</span><b class="${cls}">${esc(value)}</b></span>`;
    const coverage = Number.isFinite(data.reportDays) && data.reportDays < data.windowDays ? ` · 报表覆盖 ${data.reportDays}/${data.windowDays} 天` : "";
    const shops = data.shops || [];
    const storeLabel = shops.length ? `<span title="${esc(shops.join("、"))}"> · ${shops.length === 1 ? esc(shops[0]) : shops.length + " 家店铺"}</span>` : "";
    const periods = [["近1日",data.profit1d],["近3日",data.profit3d]];
    if (!compact) periods.push(["近7日",data.profit7d]);
    return `<span class="report-figures"><span class="report-period"><b>${esc(label)}</b> ${esc(data.fromDate)} 至 ${esc(data.toDate)}${esc(coverage)}${tableName ? " · " + esc(tableName) : ""}${storeLabel}</span>` +
      `<span class="ai-kpis">${metric("净利润",fmtMoney(data.totalProfit),signed(data.totalProfit))}${metric("扣退成交额",fmtMoney(data.totalAmount))}${metric("推广费",fmtMoney(data.totalAd))}${metric("利润率",Number.isFinite(data.profitRate) ? data.profitRate + "%" : "—",signed(data.profitRate))}</span>` +
      `<span class="report-recency">${periods.map(([t,n]) => `<span>${t}盈亏 <b class="${signed(n)}">${esc(fmtMoney(n))}</b></span>`).join("")}${compact ? "" : `<span>平衡投产（盈亏参考） <b>${Number.isFinite(data.roi) ? data.roi.toFixed(2) : "—"}</b></span>`}</span></span>`;
  }
  function recentBlock(linkId, live, saved, report, compact = false) {
    if(report?.runId && saved) return summary(saved,"本次分析",report.tableName,compact);
    const key = reports.linkKey(linkId), recent = live.byId.get(key);
    if (recent) return summary(recent,"当前报表近7天",live.tableName,compact);
    const missing = live.ids.has(key) ? "当前报表近7天缺少可汇总的数据。" : "当前报表在此范围内没有该链接。";
    return `<span class="report-period">${missing}${saved ? "" : "原诊断未留存经营数据。"}</span>` + (saved ? summary(saved,"诊断时经营数据",report.tableName,compact) : "");
  }
  function profitPreview(data,label) {
    const signed=n=>Number.isFinite(n)?(n<0?"neg":n>0?"pos":""):"";
    const value=n=>Number.isFinite(n)?fmtMoney(n):"—";
    return `<div class="report-preview"><small>${esc(label)}${data.toDate?" · "+esc(data.toDate):""}</small><span>近1日净利 <b class="${signed(data.profit1d)}">${esc(value(data.profit1d))}</b></span><span>近7日净利 <b class="${signed(data.profit7d)}">${esc(value(data.profit7d))}</b></span></div>`;
  }
  function reportPreview(linkId,live,saved,report) {
    if(report?.runId && saved) return profitPreview(saved,"分析时");
    const current=live.byId.get(reports.linkKey(linkId));
    if(current) return profitPreview(current,"当前报表");
    if(saved) return profitPreview(saved,"诊断时");
    return '<small class="report-period">没有可用的近1日和近7日经营数据。</small>';
  }
  function dailyDetails(data, report, open = false) {
    if (!data) return '';
    const rows = data.daily || [], title = rows.length < data.windowDays ? `最近 ${rows.length} 天逐日明细` : "逐日明细";
    const tableRows = [...rows].reverse().map(d => `<tr><th scope="row">${esc(d.date)}</th>${Number.isFinite(d.prof) ? `<td>${esc(fmtMoney(d.amt))}</td><td>${esc(fmtMoney(d.ad))}</td><td class="${d.prof < 0 ? "neg" : "pos"}">${esc(fmtMoney(d.prof))}</td>` : '<td colspan="3">无报表行</td>'}</tr>`).join("");
    return `<details class="report-daily"${open ? " open" : ""}><summary>查看诊断时数据与逐日明细</summary>${summary(data,"诊断区间",report.tableName)}` +
      (rows.length ? `<table><caption>${title} · ${esc(rows[0].date)} 至 ${esc(rows.at(-1).date)}</caption><thead><tr><th>日期</th><th>扣退成交额</th><th>推广费</th><th>净利润</th></tr></thead><tbody>${tableRows}</tbody></table>` : '<small>原报告仅留存区间小计。</small>') + "</details>";
  }
  function detailButton(id,live) {
    return live.ids.has(reports.linkKey(id)) ? `<button type="button" class="btn" data-report-link="${esc(id)}">查看链接明细</button>` : "";
  }
  function openLink(button,shops,parent) {
    const id = table().period(shops).ids.get(reports.linkKey(button.dataset.reportLink));
    if (!id) { toast("当前报表在此范围内没有该链接。", {kind:"warn"}); return; }
    const openedRows = rowSource;
    parent?.classList.remove("show");
    const product=table().period(shops).products.get(button.dataset.reportLink);
    board.openLink(id,{shops:product?[product.shop]:shops,detailRows:true,onClose:() => {
      if (board.getView() !== "ai" || openedRows !== board.getRows() || document.querySelector(".rmodal.show")) return;
      if (parent && view === "product") parent.classList.add("show");
      if (button.isConnected) button.focus({preventScroll:true});
    }});
  }
  function execution(r){
    return r.batches.map((batch,i)=>{
      const calls=r.calls.slice(batch.offset,batch.offset+batch.calls).map(c=>[c.model,c.returned&&'返回 '+c.returned,c.format,c.finish,c.error,(c.elapsed||0)+' ms',
        (c.usage?.total_tokens??'未知')+' tokens',c.cost==null?'费用未知':'¥'+c.cost.toFixed(5)].filter(Boolean).join(' · '));
      return '<p>'+esc([batch.stage+' '+(i+1),...calls,...(batch.issues||[])].join(' / '))+'</p>';
    }).join('');
  }
  /* 报告里一个链接对应的经营数字：独立分析用分析时留存的数字，其余优先用当前报表 */
  function figuresFor(item, live, report) {
    if (report?.runId && item.figures) return item.figures;
    return live.byId.get(reports.linkKey(item.productKey || item.linkId)) || item.figures || null;
  }
  function smallDetail(id, live) {
    return live.ids.has(reports.linkKey(id)) ? `<button type="button" class="btn sm" data-report-link="${esc(id)}">明细</button>` : "";
  }
  function planButton(key, label = "加待办") {
    const d = key && liveProduct(key);
    return d ? `<button type="button" class="btn sm" data-ops="plan" data-key="${esc(key)}">${d.pendingPlans?.length ? "查看待办" : esc(label)}</button>` : "";
  }
  function judgeButton(report, item, label = "记录判断") {
    if (report?.runId) return `<button type="button" class="btn sm ghost" data-judge="${esc(item.productKey)}" data-report-id="${esc(report.id)}">${esc(label)}</button>`;
    return item.productKey && liveProduct(item.productKey) ? `<button type="button" class="btn sm ghost" data-ops="judge" data-key="${esc(item.productKey)}">${esc(label)}</button>` : "";
  }
  function savedCard(r, it, live) {
    const data = figuresFor(it, live, r), id = it.productKey || it.linkId;
    const tags = [possibleNew(it.stage) ? '<span class="report-new-tag">可能为新品</span>' : "", it.human ? '<span class="ai-src-tag fixed">✓ 已人工纠偏</span>' : ""].join("");
    const more = itemDetails(it, true) + dailyDetails(it.figures, r);
    return card({key: r.key + "|" + id, cat: catOf(it.category), thumb: thumb(it.code || it.linkId, it.shop), title: it.title || it.linkId,
      sub: esc([it.shop, "ID " + (it.code || it.linkId)].filter(Boolean).join(" · ")), tags,
      why: it.explanation || it.reason || "原记录仅保留了分类。", todo: it.suggestion || it.action, risk: it.risk,
      kpis: kpiBlock(data), more, actions: smallDetail(id, live) + planButton(it.productKey) + judgeButton(r, it),
      note: it.urgency ? `紧急度 ${it.urgency}/5` : ""});
  }
  function savedMeta(r) {
    const parts = [name(r), shortTime(r.at), range(r), `已判断 ${r.count}${r.total == null ? "" : " / " + r.total} 个`];
    return `<span>${parts.map(esc).join(" · ")}</span>` +
      (r.missingIds?.length ? `<details class="dx-inline"><summary>遗漏 ${r.missingIds.length} 个</summary>${esc(r.missingIds.join("、"))}</details>` : "") +
      (r.total > r.count && canResume(r) ? `<button type="button" class="btn sm" data-ai-act="resumeAi" data-report-key="${esc(r.key)}">继续分析遗漏的 ${r.total - r.count} 个</button>` : "") +
      (r.runId ? `<details class="dx-inline"><summary>${esc(r.status)} · ${r.calls.length} 次请求</summary>${esc(r.basis || "")}${execution(r)}</details>` : "");
  }
  function savedCards(r) {
    const entries = bodies.get(r.key) || [];
    const live = table().period(r.shops || []);
    const counts = {};
    for (const it of entries) { const k = catOf(it.category); counts[k] = (counts[k] || 0) + 1; }
    const needle = cardSearch.trim().toLowerCase();
    const shown = entries.filter(it => (!cardCategory || catOf(it.category) === cardCategory) &&
        [it.title, it.shop, it.linkId, it.code, it.explanation, it.reason, it.suggestion, it.action].join(" ").toLowerCase().includes(needle));
    const all = entries.map(it => { const f = figuresFor(it, live, r); return {cat: catOf(it.category), y: f?.profit1d, profit: f?.totalProfit}; });
    const windowDays = entries.map(it => figuresFor(it, live, r)?.windowDays).find(Number.isFinite);
    return verdict(counts, moneyNums(all, windowDays)) + aiSummary(r.summary) +
      catBuckets(all, "report-cat", cardCategory) +
      searchBar("reportCardSearch", cardSearch, "搜索商品名 / 链接 ID / 店铺 / 原因", "默认按紧急程度排序 · 长文字点「展开全文」看") +
      grid(shown.map(it => ({cat: catOf(it.category), urgency: it.urgency, profit: figuresFor(it, live, r)?.totalProfit, html: savedCard(r, it, live)})), "这份报告里没有符合筛选条件的商品");
  }
  function feedback(report,item){
    if(!report.runId) return '';
    return '<button class="btn" data-judge="'+esc(item.productKey)+'" data-report-id="'+esc(report.id)+'">记录判断 / 复查</button>';
  }
  function reportMarkLabel(report) {
    const date = report.toDate ? report.toDate.slice(5) : report.at ? new Date(report.at).toLocaleString("zh-CN", {month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}) : "日期未记录";
    const source = report.source === "builtin_ai"
      ? [report.siteName || providerLabel(report.provider),report.agent].filter(Boolean).join(" / ")
      : name(report);
    return {date,source};
  }
  function reportMarks(product) {
    const marks = product.history.map(({report,item}) => {
      const title = `${time(report.at)} · ${name(report)} · ${range(report)}`;
      const label = reportMarkLabel(report);
      return `<span class="report-mark" title="${esc(title)}"><span class="report-mark-meta"><small class="report-mark-date">${esc(label.date)}</small><small class="report-mark-source">${esc(label.source)}</small></span>${badge(item.category)}${item.human ? '<em>人工</em>' : ''}</span>`;
    }).join("");
    return `<span class="report-votes"><small class="report-vote-head">报告标记 · ${product.history.length}</small><span class="report-vote-list">${marks}</span><span class="report-compare">点击商品查看分析说明 ›</span></span>`;
  }
  const STATUS = {
    split: {label: "意见有分歧", desc: "几份报告判得不一样，最值得你亲自看", dot: "ai-c-yellow"},
    miss: {label: "有报告漏判", desc: "有的报告没有判断这个链接", dot: "ai-c-gray"},
    agree: {label: "意见一致", desc: "各份报告判断相同，可以放心参考", dot: "ai-c-green"}
  };
  /* 对比一行：每份报告一格，意见一致时合并成一格 */
  function compareRow(p, cols, live) {
    const cells = cols.map(col => p.history.find(h => h.report.key === p.votes.get(col.sourceKey)) || null);
    const present = cells.filter(Boolean), cats = present.map(h => catOf(h.item.category));
    const kinds = [...new Set(cats)];
    const status = kinds.length > 1 ? "split" : present.length < cols.length ? "miss" : "agree";
    const tally = cats.reduce((a, k) => (a[k] = (a[k] || 0) + 1, a), {});
    const oddCat = cols.length >= 3 && kinds.length === 2 ? kinds.find(k => tally[k] === 1) : null;
    const saved = latestFigures(p), id = p.productKey || p.linkId;
    const data = live.byId.get(p.productKey) || live.byId.get(reports.linkKey(p.linkId)) || saved?.item.figures || null;
    const tip = status === "split" ? `<span class="dx-cons split">${kinds.map(k => tally[k] + " 份判" + core.CAT_MAP[k].short).join(" · ")}</span>`
      : status === "miss" ? `<span class="dx-cons miss">${cols.length - present.length} 份报告没判这个链接</span>` : "";
    const text = h => `<div class="why">${esc(h.item.explanation || h.item.reason || "原记录仅保留了分类。")}</div>${(h.item.suggestion || h.item.action) ? `<div class="todo">${esc(h.item.suggestion || h.item.action)}</div>` : ""}`;
    const cell = h => !h ? '<div class="dx-op none">这份报告没有判断这个链接</div>'
      : `<div class="dx-op${oddCat && catOf(h.item.category) === oddCat ? " odd" : ""}">${badge(h.item.category)}${h.item.human ? ' <small class="dx-who">人工</small>' : ""}${text(h)}</div>`;
    const body = status === "agree" && present.length > 1
      ? `<div class="dx-merged">${badge(present[0].item.category)}<span class="dx-who">${present.length} 份都这么判</span>${text(present[0])}<details class="dx-inline"><summary>看各份原文</summary>${present.map(h => `<p><b>${esc(reportMarkLabel(h.report).source)}</b>：${esc(h.item.explanation || h.item.reason || "")}${(h.item.suggestion || h.item.action) ? " → " + esc(h.item.suggestion || h.item.action) : ""}</p>`).join("")}</details></div>`
      : cells.map(cell).join("");
    const judgeFrom = present.find(h => h.report.runId) || present[0];
    const actions = smallDetail(id, live) + planButton(p.productKey) + (judgeFrom ? judgeButton(judgeFrom.report, judgeFrom.item, "记录我的判断") : "") +
      `<button type="button" class="btn sm ghost" data-report-product="${esc(p.key)}">全部记录</button>`;
    const html = `<div class="dx-crow st-${status}"><div class="dx-prod"><div class="t" title="${esc(p.title || p.linkId)}">${esc(p.title || p.linkId)}</div>` +
      `<div class="s">${esc([p.shop, "ID " + p.linkId].filter(Boolean).join(" · "))}</div>` +
      (data ? `<div class="f">近1日<b class="${sign(data.profit1d)}">${esc(money(data.profit1d))}</b>近${data.windowDays || 7}天<b class="${sign(data.totalProfit)}">${esc(money(data.totalProfit))}</b></div>` : "") +
      `${tip}</div>${body}<div class="dx-ops">${actions}</div></div>`;
    return {status, cat: kinds.length === 1 ? kinds[0] : null, html};
  }
  function productList(records, acrossScopes) {
    products = reports.compareProducts(records.map(r => ({...r, items:bodies.get(r.key) || []})));
    comparisonShops = acrossScopes ? [] : records[0]?.shops || [];
    const live = table().period(comparisonShops);
    const voting = new Set(products.flatMap(p => [...p.votes.keys()]));
    const cols = [];
    for (const r of [...records].filter(r => !r.archived).sort(reports.newest)) if (voting.has(r.sourceKey) && !cols.some(c => c.sourceKey === r.sourceKey)) cols.push(r);
    const chipsRow = `<div class="dx-rpts"><span>正在对比：</span>${cols.map(r => { const l = reportMarkLabel(r); return `<span class="dx-rpt" title="${esc(time(r.at) + " · " + range(r))}"><b>${esc(l.source)}</b><small>${esc(shortTime(r.at))}</small></span>`; }).join("")}<span class="dx-hint">每个来源取最新一份；换范围请点右上角「对比范围」</span></div>`;
    if (cols.length < 2) {
      return {meta: `<span>${cols.length ? "这个范围只有 1 份可计票的报告" : "这个范围没有可计票的报告"}</span>`,
        html: chipsRow + empty("对比至少需要 2 个不同来源的报告。可以在「单份报告」里看这份报告，或用「重新分析」再让一个模型判断一次。")};
    }
    const needle = keyword.trim().toLowerCase();
    const rowsAll = products.filter(p => p.votes.size).map(p => ({p, ...compareRow(p, cols, live)}));
    const counts = {split: 0, miss: 0, agree: 0};
    rowsAll.forEach(r => counts[r.status]++);
    const shown = rowsAll.filter(r => (!consFilter || r.status === consFilter) &&
      [r.p.linkId, r.p.title, r.p.shop, ...r.p.history.map(h => [h.item.explanation, h.item.reason, h.item.suggestion, h.item.action].join(" "))].join(" ").toLowerCase().includes(needle));
    const head = `<div class="dx-chead"><span>商品</span>${cols.map(r => `<span><b>${esc(reportMarkLabel(r).source)}</b> · ${esc(shortTime(r.at))}</span>`).join("")}<span></span></div>`;
    /* 一张表：有分歧 → 有漏判 → 意见一致；都判为低优先的默认收起 */
    const rank = {split: 0, miss: 1, agree: 2};
    const sorted = shown.sort((a, b) => rank[a.status] - rank[b.status] || CAT_SEQ.indexOf(a.cat) - CAT_SEQ.indexOf(b.cat));
    const folded = unfolded.has("agree-ignore") ? [] : sorted.filter(r => r.status === "agree" && r.cat === "ignore");
    const visible = sorted.filter(r => !folded.includes(r));
    const tableHtml = sorted.length ? `<div class="dx-tbl">${head}${visible.map(r => r.html).join("")}` +
      (folded.length ? `<button type="button" class="dx-fold" data-dx-unfold="agree-ignore">${folded.length} 个都判为低优先的链接默认收起，点这里展开 ▸</button>` : "") + "</div>"
      : empty("没有符合条件的商品");
    const total = rowsAll.length;
    const say = `${cols.length} 份报告共判断 <b>${total} 个</b>：<b class="neg">${counts.split} 个</b>有分歧，<b>${counts.miss} 个</b>有漏判，<b class="pos">${counts.agree} 个</b>意见一致`;
    const statusBuckets = buckets([["", "全部", total, null, "all", ""],
      ["split", STATUS.split.label, counts.split, null, STATUS.split.dot, "最值得你亲自看"],
      ["miss", STATUS.miss.label, counts.miss, null, STATUS.miss.dot, ""],
      ["agree", STATUS.agree.label, counts.agree, null, STATUS.agree.dot, "可放心参考"]], "report-cons", consFilter);
    const html = `<div class="dx-cmp" style="--n:${cols.length}">` + chipsRow + sumline(say, [], counts.split ? "建议先看有分歧的，再决定听谁的" : "没有分歧，可以按一致意见处理") +
      statusBuckets + searchBar("reportSearch", keyword, "搜索商品 / ID / 店铺 / 判断内容", "每格文字最多显示 3 行，点「全部记录」看全文") + tableHtml + "</div>";
    const r0 = cols[0];
    const meta = `<span>${esc(acrossScopes ? "跨报表对比" : basisLabel(r0))}</span><span>对比 <b>${cols.length}</b> 份报告 · <b>${total}</b> 个链接</span>`;
    return {meta, html};
  }
  function latestFigures(p) {
    return p.history.reduce((best,h) => h.item.figures && (!best || h.item.figures.toDate > best.item.figures.toDate) ? h : best, null);
  }
  function openProduct(id, showDaily = false) {
    const p = products.find(it => it.key === id);
    if (!p) return;
    const m = modal("reportProductModal", "商品诊断对比", 1080);
    const mixed = new Set(p.history.map(h => reports.groupKey(h.report))).size > 1;
    const saved = latestFigures(p), shops = comparisonShops, live = table().period(shops);
    function card({report:r,item}) {
      return `<article class="report-opinion"><header><b>${esc(name(r))}</b>${badge(item.category)}${possibleNew(item.stage)?'<span class="report-new-tag">可能为新品</span>':''}<time>${esc(time(r.at))}</time></header>${mixed ? `<small>${esc(basisLabel(r))}</small>` : ""}${item.human ? "<small>人工纠偏记录</small>" : ""}${itemPrimary(item)}${itemDetails(item)}${feedback(r,item)}${mixed ? dailyDetails(item.figures,r,showDaily && r.key === saved?.report.key) : ""}</article>`;
    }
    const latest = p.history.filter(({report:r}) => p.votes.get(r.sourceKey) === r.key);
    const earlier = p.history.filter(({report:r}) => p.votes.get(r.sourceKey) !== r.key);
    const body = m.querySelector(".mbody");
    const openEarlier = showDaily && mixed && earlier.some(h => h.report.key === saved?.report.key);
    body.innerHTML = `<div class="report-product-title"><div><b>${esc(p.title || p.linkId)}</b><small>${esc([p.shop,p.linkId,mixed ? "跨报表对比" : range(p.history[0].report)].filter(Boolean).join(" · "))}</small></div>${detailButton(p.productKey||p.linkId,live)}</div>${recentBlock(p.productKey||p.linkId,live,saved?.item.figures,saved?.report)}${mixed ? "" : dailyDetails(saved?.item.figures,p.history[0].report,showDaily)}<div class="ops-opinions">${latest.map(card).join("")}</div>${earlier.length ? `<details class="report-earlier"${openEarlier ? " open" : ""}><summary>较早或未计票的记录（${earlier.length}）</summary>${earlier.map(card).join("")}</details>` : ""}`;
    body.onclick = event => { const button = event.target.closest("[data-report-link]"); if (button) openLink(button,shops,m); };
    m.querySelector(".mfoot").innerHTML = '<button class="btn" data-aim-close="1">关闭</button>';
    m.classList.add("show");
  }
  function layout(scopeKey) {
    const recent = [...catalog.values()].filter(r => (!days || r.at >= Date.now() - days * 86400000) && !!r.archived === (view === "source" && archived)).sort(reports.newest);
    const period = `<label>诊断日期 <select id="reportDays">${[[7,"近 7 天"],[30,"近 30 天"],[0,"全部日期"]].map(([n,label]) => option(String(n),label,String(days))).join("")}</select></label>`;
    let controls, content = null, meta = null;
    const wait = () => readError ? `<div class="ai-empty">${esc(readError)} <button class="btn" data-report-retry>重新读取</button></div>` : empty("正在读取本机报告…");
    if (view === "source") {
      const sources = new Map(recent.map(r => [r.sourceKey,name(r)]));
      const list = recent.filter(r => !source || r.sourceKey === source);
      const chosen = list.find(r => r.key === selected) || ((source || archived || selected) ? list[0] : null);
      selected = chosen?.key || "";
      controls = `<label>来源 <select id="reportSource">${option("","全部来源",source)}${[...sources].map(([k,v]) => option(k,v,source)).join("")}</select></label><label>报告 <select id="reportSelect">${!source && !archived ? option("","当前报表 · 最近诊断",selected) : ""}${list.map(r => option(r.key,`${time(r.at)} · ${name(r)} · ${r.tableName || "旧报告"} · ${r.count}${r.total==null?"":" / "+r.total} 条`,selected)).join("")}</select></label><label class="report-check"><input id="reportArchived" type="checkbox"${archived ? " checked" : ""}> 已归档</label>`;
      if (chosen) {
        controls += `<div class="dx-prow"><button type="button" class="btn sm ghost" data-report-archive="${esc(chosen.key)}">${archived ? "恢复报告" : "归档报告"}</button><button type="button" class="btn sm ghost" data-report-delete="${esc(chosen.key)}">删除记录</button></div>`;
        content = prime([chosen]) ? savedCards(chosen) : wait();
        meta = savedMeta(chosen);
      } else if (source || archived) { content = empty("这个范围内没有报告"); meta = "<span>这个范围内没有报告</span>"; }
      clearUnused(new Set([selected, newestFor(scopeKey, () => true)?.key].filter(Boolean)));
    } else {
      const scopes = new Map();
      for (const r of recent) if (!scopes.has(reports.groupKey(r))) scopes.set(reports.groupKey(r),r);
      const canMix = [...scopes.values()].filter(r => r.scopeKey).length > 1;
      const preferred=recent.find(r=>r.scopeKey===scopeKey&&r.runId)?.runId;
      const active = (group === allScopes && canMix) || scopes.has(group) ? group : (preferred|| (scopes.has(scopeKey) ? scopeKey : scopes.keys().next().value));
      const subset = recent.filter(r => active === allScopes ? !!r.scopeKey : reports.groupKey(r) === active);
      controls = `<label>比较范围 <select id="reportGroup">${[...scopes].map(([k,r]) => option(k,`${k === scopeKey ? "当前 · " : ""}${basisLabel(r)} · ${time(r.at)}`,active)).join("")}${canMix ? option(allScopes,"跨报表对比 · 全部已标记范围",active) : ""}</select></label>`;
      if (!subset.length) { content = empty("还没有可比较的报告。可以点「重新分析」让模型判断，或向 Agent 发送“分析投放链接”，也可从网页版 AI 导入一份。"); meta = "<span>还没有可比较的报告</span>"; }
      else if (prime(subset)) { const list = productList(subset, active === allScopes); content = list.html; meta = list.meta; }
      else { content = wait(); meta = "<span>正在读取报告…</span>"; }
      clearUnused(new Set(subset.map(r => r.key)));
    }
    return {view, picker: `<div class="dx-picker">${period}${controls}</div>`, meta, content};
  }
  function change(t) {
    if (t.id === "reportDays") { days = Number(t.value); selected = ""; source = ""; }
    else if (t.id === "reportSource") { source = t.value; selected = ""; }
    else if (t.id === "reportSelect") selected = t.value;
    else if (t.id === "reportCategory") cardCategory = t.value;
    else if (t.id === "reportGroup") { group = t.value; consFilter = ""; }
    else if (t.id === "reportArchived") { archived = t.checked; source = ""; selected = ""; }
    else return false;
    if (t.id !== "reportCategory") { cardSearch = ""; cardCategory = ""; }
    render(); return true;
  }
  function click(t) {
    const more = t.closest("[data-dx-more]");
    if (more) {
      const host = more.closest("[data-dx-key]"), key = host?.dataset.dxKey;
      if (host) {
        const open = host.classList.toggle("open");
        if (open) openRows.add(key); else openRows.delete(key);
        more.textContent = open ? "收起 ▴" : "展开全文 ▾";
        more.setAttribute("aria-expanded", String(open));
      }
      return true;
    }
    const fold = t.closest("[data-dx-unfold]");
    if (fold) { unfolded.add(fold.dataset.dxUnfold); render(); return true; }
    const chip = t.closest("[data-report-cat],[data-report-cons]");
    if (chip) {
      if (chip.hasAttribute("data-report-cat")) cardCategory = chip.dataset.reportCat; else consFilter = chip.dataset.reportCons;
      render(); return true;
    }
    const button = t.closest("[data-report-view],[data-report-product],[data-report-history],[data-report-link],[data-report-archive],[data-report-delete],[data-report-retry]");
    if (!button) return false;
    if (button.dataset.reportLink) openLink(button,view === "product" ? comparisonShops : catalog.get(selected)?.shops || []);
    else if (button.dataset.reportHistory) openProduct(button.dataset.reportHistory,true);
    else if (button.dataset.reportProduct) openProduct(button.dataset.reportProduct);
    else if (button.dataset.reportArchive) {
      const key = button.dataset.reportArchive;
      lib.archive(key,!catalog.get(key).archived).then(refresh).then(() => { selected = ""; channel.postMessage(key); render(); }).catch(e => toast(e.message, "err"));
    } else if (button.dataset.reportDelete) {
      const key = button.dataset.reportDelete, report = catalog.get(key);
      if (!report || !confirm(`永久删除 ${name(report)} · ${time(report.at)} 这份诊断记录及其明细吗？此操作无法撤销。`)) return true;
      lib.remove(key).then(async removed => {
        if (!removed) throw Error("这份诊断记录已不存在，请重新读取报告库");
        bodies.delete(key);
        if (selected === key) selected = "";
        await refresh();
        channel.postMessage(key);
        render();
        toast("AI 诊断记录已删除");
      }).catch(e => toast(e.message, "err"));
    } else { readError = ""; view = button.dataset.reportView || view; render(); }
    return true;
  }
  return {ui, refresh, save, select(key){view="source";source="";selected=key;archived=false;days=0;render();},compare(id){view="product";group=id;days=0;render();},updated(report){const {items,...meta}=report;lib.meta(meta.key).then(stored=>{if(stored?.deleted||deletedKeys.has(meta.key)){if(stored?.deleted)remember(stored);render();return;}remember(stored||meta);bodies.set(meta.key,items);channel.postMessage(meta.key);}).catch(e=>toast(e.message,"err"));}, recoverFigures, layout, change, click, newestFor, catalog,
    isDeleted(report){return !!report&&deletedKeys.has(reports.identity(report).key);},
    isDeletedRemoteKey(key){return deletedRemoteKeys.has(key);},
    knownRemoteKeys(requireFigures=false){return [...new Set([...deletedRemoteKeys,...[...catalog.values()]
      .filter(r=>!requireFigures||r.remoteFiguresChecked||r.figureCount===r.count).map(r=>r.remoteKey).filter(Boolean)])];},
    live() { view = "source"; source = ""; selected = ""; archived = false; },
    search(id,text) { if (id === "reportCardSearch") cardSearch = text; else keyword = text; render(); },
    result(r) {
      liveKey = r.key;
      if (!prime([r])) return null;
      // 工作页只缓存判断。逐日数字由本机报告库保存。
      const items = bodies.get(r.key).map(({figures, ...item}) => [reports.linkKey(item.linkId),item.human ? {...item,_userFixed:true} : item]);
      return {...r,items:new Map(items)};
    }
  };
};
