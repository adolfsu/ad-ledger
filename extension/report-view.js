/* AI 诊断的报告目录、历史阅读和商品对比。 */
"use strict";
window.createReportView = function ({esc, render, modal, toast, providerLabel, board, tableFingerprint, fmtMoney}) {
  const lib = window.__reportLibrary, reports = window.__reports, core = window.__aiCore;
  const catalog = new Map(), bodies = new Map(), loading = new Set();
  const channel = new BroadcastChannel("adledger-report-library");
  let view = "source", days = 30, source = "", selected = "", group = "", archived = false, keyword = "", readError = "";
  let cardSearch = "", cardCategory = "";
  const allScopes = "all-reported-scopes";
  let products = [];
  let comparisonShops = [], rowSource, fingerprint, lookup, catalogRevision = 0, recoveredRevision = -1;
  let attempted = new Set();
  let liveKey = "";
  const time = at => at ? new Date(at).toLocaleString("zh-CN", {year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false}) : "日期未记录";
  const name = r => [reports.kinds[r.source] || "AI", r.source === "builtin_ai" && r.provider ? providerLabel(r.provider) : "", r.agent].filter(Boolean).join(" · ");
  const range = r => [r.tableName || "报表名未记录", r.fromDate && r.toDate ? `${r.fromDate} 至 ${r.toDate}` : "", r.presetName, (r.shops || []).join("、")].filter(Boolean).join(" · ");
  const option = (value, label, chosen) => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${esc(label)}</option>`;
  const empty = text => `<div class="ai-empty">${esc(text)}</div>`;

  function remember(meta) { catalog.set(meta.key,{...meta,shops:reports.reportShops(meta)}); }
  async function refresh() {
    const all = await lib.list(); catalog.clear(); all.forEach(remember);
    catalogRevision++;
  }
  channel.onmessage = event => { bodies.delete(event.data); refresh().then(render).catch(e => toast(e.message, "err")); };
  async function save(record) {
    if (!record?.key || !Array.isArray(record.items) || !record.items.length) return;
    const {meta, changed, replacedKey} = await lib.save(record);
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
    return [...catalog.values()].filter(r => !r.archived && r.scopeKey === scopeKey && valid(r)).sort(reports.newest)[0];
  }
  function basisLabel(r) { return range(r) + (r.fromDate ? "" : " · 范围见原报告"); }
  function itemText(item) {
    const evidence = item.evidenceKeys.map(k => core.FLAG_META[k]?.label || ({period_profit:"区间经营利润", after_adjustment:"调整后走势", sales_ad_change:"成交与推广费用变化"})[k]).filter(Boolean);
    const reason = item.reason || evidence.join("、") || "原记录仅保留了分类。";
    const lines = [[item.selectedEvidence ? "所选依据" : "报表依据", reason], ["核查建议", item.action], ["报表参考", item.reference], ["引用习惯", item.habit]];
    if (item.ruleCategory && item.ruleCategory !== item.category) lines.push(["方案复核", core.CAT_MAP[item.ruleCategory]?.label]);
    return `<dl class="report-facts">${lines.filter(pair => pair[1]).map(([k,v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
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
    const key = reports.linkKey(linkId), recent = live.byId.get(key);
    if (recent) return summary(recent,"当前报表近7天",live.tableName,compact);
    const missing = live.ids.has(key) ? "当前报表近7天缺少可汇总的数据。" : "当前报表在此范围内没有该链接。";
    return `<span class="report-period">${missing}${saved ? "" : "原诊断未留存经营数据。"}</span>` + (saved ? summary(saved,"诊断时经营数据",report.tableName,compact) : "");
  }
  function dailyDetails(data, report, open = false) {
    if (!data) return '<small class="report-period">原诊断未留存区间小计和逐日数据。</small>';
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
    board.openLink(id,{shops,detailRows:true,onClose:() => {
      if (board.getView() !== "ai" || openedRows !== board.getRows() || document.querySelector(".rmodal.show")) return;
      if (parent && view === "product") parent.classList.add("show");
      if (button.isConnected) button.focus({preventScroll:true});
    }});
  }
  function savedCards(r) {
    const entries = bodies.get(r.key) || [];
    const live = table().period(r.shops || []);
    const counts = new Map();
    for (const it of entries) counts.set(it.category, (counts.get(it.category) || 0) + 1);
    const needle = cardSearch.trim().toLowerCase();
    const shown = entries.filter(it => (!cardCategory || it.category === cardCategory) && [it.title,it.shop,it.linkId].join(" ").toLowerCase().includes(needle))
      .sort((a,b) => core.CAT_MAP[a.category].order - core.CAT_MAP[b.category].order || b.urgency - a.urgency);
    return `<div class="ai-sumnote">${esc(name(r))} · ${esc(time(r.at))} · ${esc(range(r))} · 覆盖 ${r.count}${r.total == null ? "" : " / " + r.total} 条链接</div>` +
      `<div class="report-toolbar"><label>分类 <select id="reportCategory">${option("",`全部（${entries.length}）`,cardCategory)}${core.CATEGORIES.filter(c => counts.has(c.key)).map(c => option(c.key,`${c.short}（${counts.get(c.key)}）`,cardCategory)).join("")}</select></label><input type="search" id="reportCardSearch" aria-label="搜索报告内的商品" placeholder="搜索商品名、链接 ID 或店铺" value="${esc(cardSearch)}"></div>` +
      (shown.length ? `<div class="ai-body"><div class="ai-grid">${shown.map(it => `<article class="ai-card cat-${esc(it.category)}"><div class="ai-ctop"><b>${esc(it.title || it.linkId)}</b>${badge(it.category)}${it.human ? " · 已人工纠偏" : ""}</div><small>${esc([it.shop,it.linkId].filter(Boolean).join(" · "))}</small>${recentBlock(it.linkId,live,it.figures,r)}<div class="ai-acts">${detailButton(it.linkId,live)}</div>${dailyDetails(it.figures,r)}${itemText(it)}</article>`).join("")}</div></div>` : empty("这份报告里没有符合筛选条件的商品"));
  }
  function productList(records, acrossScopes) {
    products = reports.compareProducts(records.map(r => ({...r, items:bodies.get(r.key) || []})));
    comparisonShops = acrossScopes ? [] : records[0]?.shops || [];
    const live = table().period(comparisonShops);
    const needle = keyword.trim().toLowerCase();
    const rows = products.filter(p => [p.linkId,p.title,p.shop].join(" ").toLowerCase().includes(needle));
    return `<div class="report-product-head"><input type="search" id="reportSearch" aria-label="搜索商品" placeholder="搜索商品名、链接 ID 或店铺" value="${esc(keyword)}"><span>每个来源对每条链接只计最近一次有效判断。${acrossScopes ? "当前跨报表比较，点商品查看各自的报表和统计区间。" : "点商品查看各份报告。"}</span></div>` +
      (rows.length ? `<div class="report-products">${rows.map(p => {
        const saved = latestFigures(p), id = esc(p.linkId);
        const votes = core.CATEGORIES.filter(c => p.counts[c.key]).map(c => badge(c.key,`${c.short} ${p.counts[c.key]}`)).join("");
        const detail = detailButton(p.linkId,live) || (saved ? `<button type="button" class="btn" data-report-history="${id}">查看报告明细</button>` : "");
        return `<article class="report-product-row"><button type="button" class="report-product" data-report-product="${id}"><span class="report-product-name"><b>${esc(p.title || p.linkId)}</b><small>${esc([p.shop,p.linkId].filter(Boolean).join(" · "))}</small></span><span class="report-product-data">${recentBlock(p.linkId,live,saved?.item.figures,saved?.report,true)}</span><span class="report-votes">${votes || "暂无 AI 投票"}<span class="report-compare">对比诊断 ›</span></span></button>${detail}</article>`;
      }).join("")}</div>` : empty("没有符合条件的商品"));
  }
  function latestFigures(p) {
    return p.history.reduce((best,h) => h.item.figures && (!best || h.item.figures.toDate > best.item.figures.toDate) ? h : best, null);
  }
  function openProduct(id, showDaily = false) {
    const p = products.find(it => it.linkId === id);
    if (!p) return;
    const m = modal("reportProductModal", "商品诊断对比", 790);
    const mixed = new Set(p.history.map(h => reports.groupKey(h.report))).size > 1;
    const saved = latestFigures(p), shops = comparisonShops, live = table().period(shops);
    function card({report:r,item}) {
      return `<article class="report-opinion"><header><b>${esc(name(r))}</b>${badge(item.category)}<time>${esc(time(r.at))}</time></header>${mixed ? `<small>${esc(basisLabel(r))}</small>` : ""}${item.human ? "<small>人工纠偏记录</small>" : ""}${itemText(item)}${mixed ? dailyDetails(item.figures,r,showDaily && r.key === saved?.report.key) : ""}</article>`;
    }
    const latest = p.history.filter(({report:r}) => p.votes.get(r.sourceKey) === r.key);
    const earlier = p.history.filter(({report:r}) => p.votes.get(r.sourceKey) !== r.key);
    const body = m.querySelector(".mbody");
    const openEarlier = showDaily && mixed && earlier.some(h => h.report.key === saved?.report.key);
    body.innerHTML = `<div class="report-product-title"><div><b>${esc(p.title || id)}</b><small>${esc([p.shop,id,mixed ? "跨报表对比" : range(p.history[0].report)].filter(Boolean).join(" · "))}</small></div>${detailButton(id,live)}</div>${recentBlock(id,live,saved?.item.figures,saved?.report)}${mixed ? "" : dailyDetails(saved?.item.figures,p.history[0].report,showDaily)}${latest.map(card).join("")}${earlier.length ? `<details class="report-earlier"${openEarlier ? " open" : ""}><summary>较早或未计票的记录（${earlier.length}）</summary>${earlier.map(card).join("")}</details>` : ""}`;
    body.onclick = event => { const button = event.target.closest("[data-report-link]"); if (button) openLink(button,shops,m); };
    m.querySelector(".mfoot").innerHTML = '<button class="btn" data-aim-close="1">关闭</button>';
    m.classList.add("show");
  }
  function layout(scopeKey) {
    const recent = [...catalog.values()].filter(r => (!days || r.at >= Date.now() - days * 86400000) && !!r.archived === (view === "source" && archived)).sort(reports.newest);
    const period = `<label>诊断日期 <select id="reportDays">${[[7,"近 7 天"],[30,"近 30 天"],[0,"全部日期"]].map(([n,label]) => option(String(n),label,String(days))).join("")}</select></label>`;
    const tabs = `<div class="report-toolbar"><div class="report-tabs" role="group" aria-label="诊断视角">${[["source","按来源看"],["product","按商品对比"]].map(([key,label]) => `<button type="button" data-report-view="${key}" aria-pressed="${view === key}" class="btn${view === key ? " on" : " ghost"}">${label}</button>`).join("")}</div>${period}`;
    let controls, content = null;
    const wait = () => readError ? `<div class="ai-empty">${esc(readError)} <button class="btn" data-report-retry>重新读取</button></div>` : empty("正在读取本机报告…");
    if (view === "source") {
      const sources = new Map(recent.map(r => [r.sourceKey,name(r)]));
      const list = recent.filter(r => !source || r.sourceKey === source);
      const chosen = list.find(r => r.key === selected) || ((source || archived || selected) ? list[0] : null);
      selected = chosen?.key || "";
      controls = `<label>来源 <select id="reportSource">${option("","全部来源",source)}${[...sources].map(([k,v]) => option(k,v,source)).join("")}</select></label><label>报告 <select id="reportSelect">${!source && !archived ? option("","当前报表 · 最近诊断",selected) : ""}${list.map(r => option(r.key,`${time(r.at)} · ${name(r)} · ${r.tableName || "旧报告"} · ${r.count} 条`,selected)).join("")}</select></label><label class="report-check"><input id="reportArchived" type="checkbox"${archived ? " checked" : ""}> 已归档</label>`;
      if (chosen) {
        controls += `<button type="button" class="btn ghost" data-report-archive="${esc(chosen.key)}">${archived ? "恢复报告" : "归档报告"}</button>`;
        content = prime([chosen]) ? savedCards(chosen) : wait();
      } else if (source || archived) content = empty("这个范围内没有报告");
      clearUnused(new Set([selected, newestFor(scopeKey, () => true)?.key].filter(Boolean)));
    } else {
      const groups = new Map();
      for (const r of recent) if (!groups.has(reports.groupKey(r))) groups.set(reports.groupKey(r),r);
      const canMix = [...groups.values()].filter(r => r.scopeKey).length > 1;
      const active = (group === allScopes && canMix) || groups.has(group) ? group : (groups.has(scopeKey) ? scopeKey : groups.keys().next().value);
      const subset = recent.filter(r => active === allScopes ? !!r.scopeKey : reports.groupKey(r) === active);
      controls = `<label>比较范围 <select id="reportGroup">${[...groups].map(([k,r]) => option(k,`${k === scopeKey ? "当前 · " : ""}${basisLabel(r)} · ${time(r.at)}`,active)).join("")}${canMix ? option(allScopes,"跨报表对比 · 全部已标记范围",active) : ""}</select></label>`;
      content = !subset.length ? empty("还没有可比较的报告。可向 Agent 发送“分析投放链接”，也可从网页版 AI 导入一份。") : prime(subset) ? productList(subset,active === allScopes) : wait();
      clearUnused(new Set(subset.map(r => r.key)));
    }
    return {toolbar:tabs + controls + "</div>", content};
  }
  function change(t) {
    if (t.id === "reportDays") { days = Number(t.value); selected = ""; source = ""; }
    else if (t.id === "reportSource") { source = t.value; selected = ""; }
    else if (t.id === "reportSelect") selected = t.value;
    else if (t.id === "reportCategory") cardCategory = t.value;
    else if (t.id === "reportGroup") group = t.value;
    else if (t.id === "reportArchived") { archived = t.checked; source = ""; selected = ""; }
    else return false;
    if (t.id !== "reportCategory") { cardSearch = ""; cardCategory = ""; }
    render(); return true;
  }
  function click(t) {
    const button = t.closest("[data-report-view],[data-report-product],[data-report-history],[data-report-link],[data-report-archive],[data-report-retry]");
    if (!button) return false;
    if (button.dataset.reportLink) openLink(button,view === "product" ? comparisonShops : catalog.get(selected)?.shops || []);
    else if (button.dataset.reportHistory) openProduct(button.dataset.reportHistory,true);
    else if (button.dataset.reportProduct) openProduct(button.dataset.reportProduct);
    else if (button.dataset.reportArchive) {
      const key = button.dataset.reportArchive;
      lib.archive(key,!catalog.get(key).archived).then(refresh).then(() => { selected = ""; channel.postMessage(key); render(); }).catch(e => toast(e.message, "err"));
    } else { readError = ""; view = button.dataset.reportView || view; render(); }
    return true;
  }
  return {refresh, save, recoverFigures, layout, change, click, newestFor, catalog, live() { view = "source"; source = ""; selected = ""; archived = false; },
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
