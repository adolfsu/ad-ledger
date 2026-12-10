/* AI 诊断的报告目录、历史阅读和商品对比。 */
"use strict";
window.createReportView = function ({esc, render, modal, toast, providerLabel}) {
  const lib = window.__reportLibrary, reports = window.__reports, core = window.__aiCore;
  const catalog = new Map(), bodies = new Map(), loading = new Set();
  const channel = new BroadcastChannel("adledger-report-library");
  let view = "source", days = 30, source = "", selected = "", group = "", archived = false, keyword = "", readError = "";
  let cardSearch = "", cardCategory = "";
  const allScopes = "all-reported-scopes";
  let products = [];
  let liveKey = "";
  const time = at => at ? new Date(at).toLocaleString("zh-CN", {year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false}) : "日期未记录";
  const name = r => [reports.kinds[r.source] || "AI", r.source === "builtin_ai" && r.provider ? providerLabel(r.provider) : "", r.agent].filter(Boolean).join(" · ");
  const range = r => [r.tableName || "报表名未记录", r.fromDate && r.toDate ? `${r.fromDate} 至 ${r.toDate}` : "", r.presetName, (r.shops || []).join("、")].filter(Boolean).join(" · ");
  const option = (value, label, chosen) => `<option value="${esc(value)}"${value === chosen ? " selected" : ""}>${esc(label)}</option>`;
  const empty = text => `<div class="ai-empty">${esc(text)}</div>`;

  async function refresh() {
    const all = await lib.list(); catalog.clear(); all.forEach(r => catalog.set(r.key, r));
  }
  channel.onmessage = event => { bodies.delete(event.data); refresh().then(render).catch(e => toast(e.message, "err")); };
  async function save(record) {
    if (!record?.key || !Array.isArray(record.items) || !record.items.length) return;
    const {meta, changed, replacedKey} = await lib.save(record);
    if (replacedKey) { catalog.delete(replacedKey); bodies.delete(replacedKey); if (selected === replacedKey) selected = meta.key; }
    catalog.set(meta.key, meta);
    if (changed) { bodies.delete(meta.key); channel.postMessage(meta.key); }
    return meta;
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
  function savedCards(r) {
    const entries = bodies.get(r.key) || [];
    const counts = new Map();
    for (const it of entries) counts.set(it.category, (counts.get(it.category) || 0) + 1);
    const needle = cardSearch.trim().toLowerCase();
    const shown = entries.filter(it => (!cardCategory || it.category === cardCategory) && [it.title,it.shop,it.linkId].join(" ").toLowerCase().includes(needle))
      .sort((a,b) => core.CAT_MAP[a.category].order - core.CAT_MAP[b.category].order || b.urgency - a.urgency);
    return `<div class="ai-sumnote">${esc(name(r))} · ${esc(time(r.at))} · ${esc(range(r))} · 覆盖 ${r.count}${r.total == null ? "" : " / " + r.total} 条链接</div>` +
      `<div class="report-toolbar"><label>分类 <select id="reportCategory">${option("",`全部（${entries.length}）`,cardCategory)}${core.CATEGORIES.filter(c => counts.has(c.key)).map(c => option(c.key,`${c.short}（${counts.get(c.key)}）`,cardCategory)).join("")}</select></label><input type="search" id="reportCardSearch" aria-label="搜索报告内的商品" placeholder="搜索商品名、链接 ID 或店铺" value="${esc(cardSearch)}"></div>` +
      (shown.length ? `<div class="ai-body"><div class="ai-grid">${shown.map(it => `<article class="ai-card cat-${esc(it.category)}"><div class="ai-ctop">${badge(it.category)}${it.human ? " · 已人工纠偏" : ""}</div><b>${esc(it.title || it.linkId)}</b><small>${esc([it.shop,it.linkId].filter(Boolean).join(" · "))}</small>${itemText(it)}</article>`).join("")}</div></div>` : empty("这份报告里没有符合筛选条件的商品"));
  }
  function productList(records, acrossScopes) {
    products = reports.compareProducts(records.map(r => ({...r, items:bodies.get(r.key) || []})));
    const needle = keyword.trim().toLowerCase();
    const rows = products.filter(p => [p.linkId,p.title,p.shop].join(" ").toLowerCase().includes(needle));
    return `<div class="report-product-head"><input type="search" id="reportSearch" aria-label="搜索商品" placeholder="搜索商品名、链接 ID 或店铺" value="${esc(keyword)}"><span>每个来源对每条链接只计最近一次有效判断。${acrossScopes ? "当前跨报表比较，点商品查看各自的报表和统计区间。" : "点商品查看各份报告。"}</span></div>` +
      (rows.length ? `<div class="report-products">${rows.map(p => `<button type="button" class="report-product" data-report-product="${esc(p.linkId)}"><span><b>${esc(p.title || p.linkId)}</b><small>${esc([p.shop,p.linkId].filter(Boolean).join(" · "))}</small></span><span class="report-votes">${core.CATEGORIES.filter(c => p.counts[c.key]).map(c => badge(c.key,`${c.short} ${p.counts[c.key]}`)).join("") || "暂无 AI 投票"}</span><span class="report-chevron" aria-hidden="true">›</span></button>`).join("")}</div>` : empty("没有符合条件的商品"));
  }
  function openProduct(id) {
    const p = products.find(it => it.linkId === id);
    if (!p) return;
    const m = modal("reportProductModal", "商品诊断对比", 790);
    const mixed = new Set(p.history.map(h => reports.groupKey(h.report))).size > 1;
    function card({report:r,item}) {
      return `<article class="report-opinion"><header><b>${esc(name(r))}</b>${badge(item.category)}<time>${esc(time(r.at))}</time></header>${mixed ? `<small>${esc(basisLabel(r))}</small>` : ""}${item.human ? "<small>人工纠偏记录</small>" : ""}${itemText(item)}</article>`;
    }
    const latest = p.history.filter(({report:r}) => p.votes.get(r.sourceKey) === r.key);
    const earlier = p.history.filter(({report:r}) => p.votes.get(r.sourceKey) !== r.key);
    m.querySelector(".mbody").innerHTML = `<div class="report-product-title"><b>${esc(p.title || id)}</b><small>${esc([p.shop,id,mixed ? "跨报表对比" : range(p.history[0].report)].filter(Boolean).join(" · "))}</small></div>${latest.map(card).join("")}${earlier.length ? `<details class="report-earlier"><summary>较早或未计票的记录（${earlier.length}）</summary>${earlier.map(card).join("")}</details>` : ""}`;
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
    const button = t.closest("[data-report-view],[data-report-product],[data-report-archive],[data-report-retry]");
    if (!button) return false;
    if (button.dataset.reportProduct) openProduct(button.dataset.reportProduct);
    else if (button.dataset.reportArchive) {
      const key = button.dataset.reportArchive;
      lib.archive(key,!catalog.get(key).archived).then(refresh).then(() => { selected = ""; channel.postMessage(key); render(); }).catch(e => toast(e.message, "err"));
    } else { readError = ""; view = button.dataset.reportView || view; render(); }
    return true;
  }
  return {refresh, save, layout, change, click, newestFor, catalog, live() { view = "source"; source = ""; selected = ""; archived = false; },
    search(id,text) { if (id === "reportCardSearch") cardSearch = text; else keyword = text; render(); },
    result(r) { liveKey = r.key; if (!prime([r])) return null; return {...r, items: new Map(bodies.get(r.key).map(it => [it.linkId.toLowerCase(),it.human ? {...it, _userFixed:true} : it]))}; }
  };
};
