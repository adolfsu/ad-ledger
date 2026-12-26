/* 投放利润看板 · AI 诊断核心引擎（纯逻辑，零 DOM 依赖，浏览器与 Node 测试通用）
 *
 * 职责：
 *   1. 三本档案默认结构与校验（预设分析方案 + 个人操盘习惯本 + 纠偏反馈日志 + 实战画像）；
 *   2. 本地算账体检引擎：按自然日窗口精确计算连亏天数、1/3/7日亏损、防偶发单虚假高利润率、波动率与历史调整关联；
 *   3. 构造精炼提示词（批量诊断 / 习惯提炼 / 本地 Agent 一键指令）与容错 JSON 解析；
 *   4. 规则修改建议单的应用与对比预览。
 */
(function (root) {
  "use strict";

  var CATEGORIES = [
    { key: "stop",   label: "紧急止损 / 考虑关停", short: "紧急止损", color: "red",    order: 1, desc: "持续大额亏损、多次调整仍无效、或成交极度不稳定且持续烧钱" },
    { key: "adjust", label: "持续亏损 / 继续调整", short: "继续调整", color: "orange", order: 2, desc: "连续亏损或触及方案的大额亏损线，优先核查成交、推广费和近期调整" },
    { key: "minor",  label: "偶有亏损 / 择机微调", short: "偶有亏损", color: "yellow", order: 3, desc: "整体微盈或打平、偶发1~2天亏损，或成交有波动可精细化微调" },
    { key: "watch",  label: "观察中 / 暂不动",     short: "观察中",   color: "blue",   order: 4, desc: "刚调整完处于观察期、亏损明显收窄、或偶发单数据不足暂不轻动" },
    { key: "scale",  label: "盈利良好 / 建议拉升", short: "盈利拉升", color: "green",  order: 5, desc: "利润率达标（默认>30%）且日常稳定成交（排除偶发一两单虚假高利），适合拉升流量" },
    { key: "ignore", label: "低优先 / 忽略",       short: "低优先",   color: "gray",   order: 6, desc: "无推广费、纯自然单或体量极小" }
  ];

  var CAT_MAP = {};
  CATEGORIES.forEach(function (c) { CAT_MAP[c.key] = c; });

  var FLAG_META = {
    persistent: { label:'持续小亏',tone:'amber' },
    decline: { label:'利润减少',tone:'amber' },
    consec_loss:        { label: "连续亏损",       tone: "red" },
    big_loss_1d:        { label: "单日大亏",       tone: "red" },
    big_loss_3d:        { label: "3日大亏",        tone: "red" },
    big_loss_7d:        { label: "7日大亏",        tone: "red" },
    good_profit_stable: { label: "稳健高利",       tone: "green" },
    fake_high_profit:   { label: "高利待核实",   tone: "amber" },
    unstable_sales:     { label: "成交不稳定",     tone: "amber" },
    worsening:          { label: "走势恶化",       tone: "red" },
    improving:          { label: "亏损收窄/回暖",  tone: "blue" },
    recent_adj:         { label: "近期调过",       tone: "blue" },
    has_plan:           { label: "已有待办计划",   tone: "gray" }
  };

  var DEFAULT_THRESHOLDS = {
    consecLossDays: 3,     // 持续亏损天数：连续 ≥ 3 天
    bigLoss1d: 30,         // 大额亏损：单日 ≥ ¥30
    bigLoss3d: 100,        // 大额亏损：近 3 日累计 ≥ ¥100
    bigLoss7d: 200,        // 大额亏损：近 7 日累计 ≥ ¥200
    goodProfitRate: 30,    // 盈利良好：利润率 > 30%
    minStableRatio: 0.7,   // 稳定成交：活跃成交天数占窗口 ≥ 70%（7天里至少5天）
    maxTop1DayShare: 0.55, // 防偶发单：最高单日成交额占比 ≤ 55%
    minDailyAmount: 50     // 最低日均成交额（排除极小体量虚假高利润率）
  };

  var THRESHOLD_LABELS = {
    consecLossDays:  { name: "持续亏损天数",      unit: "天",  min: 1, max: 30, step: 1 },
    bigLoss1d:       { name: "单日大额亏损线",    unit: "元",  min: 1, max: 100000, step: 5 },
    bigLoss3d:       { name: "3日累计大额亏损线", unit: "元",  min: 1, max: 300000, step: 10 },
    bigLoss7d:       { name: "7日累计大额亏损线", unit: "元",  min: 1, max: 500000, step: 10 },
    goodProfitRate:  { name: "盈利良好利润率线",  unit: "%",   min: 1, max: 95, step: 1 },
    minStableRatio:  { name: "稳定成交活跃占比",  unit: "%",   min: 0.1, max: 1, step: 0.05, isRatio: true },
    maxTop1DayShare: { name: "单日成交占比上限",  unit: "%",   min: 0.2, max: 1, step: 0.05, isRatio: true },
    minDailyAmount:  { name: "稳定日均成交门槛",  unit: "元",  min: 0, max: 100000, step: 10 }
  };

  function defaultProfile() {
    var now = Date.now();
    var iso = new Date(now).toISOString();
    return {
      v: 1,
      updatedAt: now,
      activePresetId: "default_full",
      presets: [
        {
          id: "default_full",
          name: "日常全面体检（默认）",
          desc: "按 3天连亏 / 30·100·200 大额亏损 / >30% 稳定成交标准，对全部在投链接做 6 桶分类与动作建议。",
          days: 7,
          minAd: 0,
          minAmount: 0,
          includeNoAd: false,
          thresholds: Object.assign({}, DEFAULT_THRESHOLDS),
          customPrompt: "判断「盈利良好 / 建议拉升」时，必须同时满足利润率 > 30% 且日常稳定成交，严禁把偶发一两单的虚假高利润率误判为拉升；若最近 3 天内刚做过投放调整且亏损没有恶化，优先归入「观察中 / 暂不动」。",
          updatedAt: now
        },
        {
          id: "stop_bleeding",
          name: "紧急止血排查",
          desc: "筛选持续亏损、触及大额亏损线及调整后继续恶化的链接。",
          days: 7,
          minAd: 10,
          minAmount: 0,
          includeNoAd: false,
          thresholds: Object.assign({}, DEFAULT_THRESHOLDS),
          customPrompt: "优先查看仍在扩大亏损且尚未处理的链接，结合调整记录选出下一步应核查的证据。",
          updatedAt: now
        },
        {
          id: "scale_winners",
          name: "潜力放量挖掘",
          desc: "筛选盈利达标且有持续成交的链接，核对成交稳定性与近期走势。",
          days: 14,
          minAd: 0,
          minAmount: 100,
          includeNoAd: true,
          thresholds: Object.assign({}, DEFAULT_THRESHOLDS, { minDailyAmount: 80 }),
          customPrompt: "排除依靠偶发成交的高利润率，优先跟进稳定盈利、近期走势平稳的链接。",
          updatedAt: now
        }
      ],
      habits: [
        {
          id: "h_init_loss",
          text: "亏损判定参考：连续亏损 ≥ 3 天视为持续亏损；单日亏 ≥ ¥30、近 3 日累亏 ≥ ¥100、近 7 日累亏 ≥ ¥200 视为大额亏损，需优先控亏或止损。",
          source: "init",
          createdAt: iso,
          updatedAt: now
        },
        {
          id: "h_init_profit",
          text: "盈利良好必须满足利润率 > 30% 且日常稳定成交（多数天有成交、不靠单日偶发一单撑起来）；偶发高利润率归为观察中，不可盲目拉升流量。",
          source: "init",
          createdAt: iso,
          updatedAt: now
        }
      ],
      feedback: [],
      deletedPresetIds: {},
      deletedHabitIds: {}
    };
  }

  function normThresholds(th) {
    var out = Object.assign({}, DEFAULT_THRESHOLDS);
    if (!th || typeof th !== "object") return out;
    Object.keys(DEFAULT_THRESHOLDS).forEach(function (k) {
      var v = Number(th[k]);
      if (isFinite(v) && v >= 0) out[k] = v;
    });
    if (out.minStableRatio > 1) out.minStableRatio = Math.min(1, out.minStableRatio / 100);
    if (out.maxTop1DayShare > 1) out.maxTop1DayShare = Math.min(1, out.maxTop1DayShare / 100);
    return out;
  }

  function ensureProfile(raw) {
    var def = defaultProfile();
    if (!raw || typeof raw !== "object") return def;
    var presets = Array.isArray(raw.presets) && raw.presets.length ? raw.presets : def.presets;
    const legacyDefaults = {
      stop_bleeding: ["重点筛选连续亏损、触发 30/100/200 大额亏损线、以及多次调整仍无效的烧钱链接，给出降限额或关停方案。", "重点关注止损优先级：先识别应该立刻关停付费或大幅砍限额的链接，再区分可以通过微调投产目标救回来的链接；给建议时尽量写出具体调整项与方向。"],
      scale_winners: ["聚焦利润率 > 30%、出单稳定、平衡投产余量足的优质链接，找出可以放大预算与拉升流量的标的。", "严格过滤掉「偶发单虚假高利润率」链接，只把连续稳定出单、盈利扎实且未出现下滑趋势的链接归入「盈利良好 / 建议拉升」，并给出放量节奏建议（防止猛加预算拉崩投产）。"]
    };
    presets = presets.map(function (p) {
      if (Object.hasOwn(legacyDefaults, p.id)) {
        const [desc, prompt] = legacyDefaults[p.id], current = def.presets.find(x => x.id === p.id);
        p = {...p, desc:p.desc === desc ? current.desc : p.desc, customPrompt:p.customPrompt === prompt ? current.customPrompt : p.customPrompt};
      }
      return Object.assign({
        id: "p_" + Date.now(),
        name: "未命名方案",
        desc: "",
        days: 7,
        minAd: 0,
        minAmount: 0,
        includeNoAd: false,
        customPrompt: "",
        updatedAt: Date.now()
      }, p, {
        days: Number(p.days) >= 0 ? Number(p.days) : 7,
        minAd: Math.max(0, Number(p.minAd) || 0),
        minAmount: Math.max(0, Number(p.minAmount) || 0),
        includeNoAd: !!p.includeNoAd,
        thresholds: normThresholds(p.thresholds)
      });
    });
    var activePresetId = raw.activePresetId || presets[0].id;
    if (!presets.some(function (p) { return p.id === activePresetId; })) activePresetId = presets[0].id;
    return {
      v: Number(raw.v) || 1,
      updatedAt: Number(raw.updatedAt) || Date.now(),
      activePresetId: activePresetId,
      presets: presets,
      habits: Array.isArray(raw.habits) ? raw.habits.filter(function (h) { return h && h.text; }) : def.habits,
      feedback: Array.isArray(raw.feedback) ? raw.feedback.slice(0, 100) : [],
      deletedPresetIds: raw.deletedPresetIds && typeof raw.deletedPresetIds === "object" ? raw.deletedPresetIds : {},
      deletedHabitIds: raw.deletedHabitIds && typeof raw.deletedHabitIds === "object" ? raw.deletedHabitIds : {}
    };
  }

  /* ---------------- 日期与数值工具 ---------------- */
  const ops = typeof module !== 'undefined' ? require('./operations.js') : root.__ops;
  const r2 = ops.round;
  function r1(n) { return Math.round((Number(n) || 0) * 10) / 10; }
  function normKey(s) { return String(s || "").trim().toLowerCase(); }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function fmtDateObj(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function shiftDate(ds, delta) {
    var p = String(ds || "").split("-").map(Number);
    if (p.length < 3 || !p[0]) return "";
    var d = new Date(p[0], p[1] - 1, p[2]);
    d.setDate(d.getDate() + delta);
    return fmtDateObj(d);
  }
  function dayDiff(a, b) {
    if (!a || !b) return 0;
    var pa = String(a).slice(0, 10).split("-").map(Number);
    var pb = String(b).slice(0, 10).split("-").map(Number);
    if (pa.length < 3 || pb.length < 3) return 0;
    return Math.round((new Date(pb[0], pb[1] - 1, pb[2]) - new Date(pa[0], pa[1] - 1, pa[2])) / 864e5);
  }
  function calcRoi(amount, ad, profit) {
    var rate = amount > 0 ? Math.round((ad + profit) / amount * 1e5) / 1e5 : NaN;
    return (isNaN(rate) || rate <= 0) ? NaN : Math.round(1 / rate * 100) / 100;
  }

  /* ---------------- 本地算账体检引擎 ---------------- */
  /* 输入：
   *   rows: 利润表全部行数组
   *   records: 调整记录数组
   *   plans: 调整计划数组
   *   opts: { days, shops(Set|Array), preset, verdictFn(rec) }
   * 输出：
   *   { scope: { latestDate, fromDate, toDate, windowDays, totalLinksBeforeFilter, filteredOutNoAd, ... }, digests: [...] }
   */
  function buildLinkDigests(rows, records, plans, opts) {
    opts = opts || {};
    var preset = opts.preset || defaultProfile().presets[0];
    var th = normThresholds(preset.thresholds);
    var days = Number(opts.days ?? preset.days ?? 7);
    var shopSet = null;
    if (opts.shops) {
      var arr = Array.isArray(opts.shops) ? opts.shops : Array.from(opts.shops);
      if (arr.length) shopSet = new Set(arr);
    }

    /* 1. 先按店铺过滤，找出数据覆盖到的最新日期与最早日期 */
    const directory = ops.directory(rows||[]);
    const shopDays = new Map();
    let invalidRows = 0;
    const unassigned=[];
    var validRows = [];
    const reportDates = new Set();
    var minDate = "", maxDate = "";
    for (var i = 0; i < (rows || []).length; i++) {
      var r = rows[i];
      if (!r) continue;
      var code = String(r["店铺款式编码"] || "").trim();
      const d = ops.dayOf(r);
      if (shopSet && !shopSet.has(r["店铺名称"] || "")) continue;
      if (!d) { invalidRows++; continue; }
      if (!code) unassigned.push({date:d,profit:ops.number(r['利润-经营利润'])});
      else validRows.push(r);
      reportDates.add(d);
      const shop = String(r['店铺名称']||'').trim();
      if (!shopDays.has(shop)) shopDays.set(shop,new Set());
      shopDays.get(shop).add(d);
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }

    if (!maxDate) {
      return {
        scope: { latestDate: "", fromDate: "", toDate: "", windowDays: 0, totalRows: 0, totalLinks: 0, skippedCount: 0,invalidRows },
        digests: []
      };
    }

    var fromDate = days > 0 ? shiftDate(maxDate, -(days - 1)) : minDate;
    if (fromDate < minDate && days === 0) fromDate = minDate;
    var toDate = maxDate;
    var spanDays = Math.max(1, dayDiff(fromDate, toDate) + 1);
    var winDates = [];
    for (var k = 0; k < spanDays; k++) winDates.push(shiftDate(fromDate, k));

    /* 2. 预建记录索引与待办计划索引（按归一化 linkId） */
    var recMap = new Map();
    (records || []).forEach(function (rec) {
      if(!rec?.linkId) return;
      var lk = directory.resolve(rec);
      if (!lk) return;
      if (!recMap.has(lk)) recMap.set(lk, []);
      recMap.get(lk).push(rec);
    });
    recMap.forEach(function (list) {
      list.sort(function (a, b) { return String(b.time || "").localeCompare(String(a.time || "")); });
    });

    var planMap = new Map();
    (plans || []).forEach(function (p) {
      if(!p?.linkId) return;
      var lk = directory.resolve(p);
      if (!lk) return;
      if (!planMap.has(lk)) planMap.set(lk, []);
      planMap.get(lk).push(p);
    });

    /* 3. 按链接聚合窗口内每日明细 */
    var linkMap = new Map();
    var windowRowCount = 0;
    for (var j = 0; j < validRows.length; j++) {
      var row = validRows[j];
      var dt = ops.dayOf(row);
      if(dt>=fromDate) windowRowCount++;
      var id = String(row["店铺款式编码"] || "").trim();
      var lk = ops.rowKey(row);
      var entry = linkMap.get(lk);
      if (!entry) {
        entry = {
          // 旧接口只有 linkId，跨店重号时分配唯一标识，原编码留给明细和台账。
          linkId: directory.byCode.get(normKey(id)).size>1 || id.startsWith('@') ? '@'+encodeURIComponent(lk) : id,
          code:id, productKey:lk,
          title: String(row["商品名称"] || "").trim(),
          shop: String(row["店铺名称"] || "").trim(),
          shops: new Set(),
          daysMap: new Map()
        };
        linkMap.set(lk, entry);
      }
      if (!entry.title && row["商品名称"]) entry.title = String(row["商品名称"]).trim();
      if (row["店铺名称"]) entry.shops.add(String(row["店铺名称"]).trim());
      ops.addRow(entry.daysMap,dt,row);
    }

    var date3Start = shiftDate(toDate, -2);
    var date7Start = shiftDate(toDate, -6);
    const reportDays = winDates.filter(date => reportDates.has(date)).length;
    const adjustmentDays = Number(opts.adjustmentDays ?? 7);
    const earliestAdjustment = adjustmentDays > 0 ? shiftDate(toDate, -adjustmentDays) : fromDate;

    var digests = [];
    var skippedCount = 0;
    var incompleteCount = 0;

    linkMap.forEach(function (entry, lk) {
      if (![...entry.daysMap.keys()].some(date=>date>=fromDate)) return;
      const opsData=ops.inspect(entry,shopDays.get(entry.shop),reportDates,recMap.get(lk)||[],toDate,opts);
      const selected=ops.period(entry.daysMap,toDate,spanDays);
      const incomplete = selected.profit===null || selected.amount===null || selected.ad===null;
      if(incomplete) incompleteCount++;
      const covers3d=spanDays>=3 && opsData.periods[3].valid===3;
      const covers7d=spanDays>=7 && opsData.periods[7].valid===7;
      var totalAmount = 0, totalCost = 0, totalProfit = 0, totalGm = 0, totalAd = 0;
      var activeDays = 0, adDays = 0, profitDays = 0, lossDays = 0;
      var maxSingleDayAmount = 0, maxSingleDayLoss = 0, maxLossDate = "";
      var profit1d = 0, profit3d = 0, profit7d = 0;
      var lastDataDate = "", lastDayProfit = 0;
      var seriesFull = [];

      /* 缺日仅作为序列占位，完整性由各商品和指标分别判断。 */
      for (var w = 0; w < winDates.length; w++) {
        var wd = winDates[w];
        var cell = entry.daysMap.get(wd);
        var amt = cell ? cell.amt : 0;
        var cost = cell ? cell.cost : 0;
        var prof = cell ? cell.prof : 0;
        var gm = cell ? cell.gm : 0;
        var ad = cell ? cell.ad : 0;

        totalAmount += amt;
        totalCost += cost;
        totalProfit += prof;
        totalGm += gm;
        totalAd += ad;

        if (amt > 0) activeDays++;
        if (ad > 0) adDays++;
        if (prof > 0) profitDays++;
        if (prof < 0) lossDays++;
        if (amt > maxSingleDayAmount) maxSingleDayAmount = amt;
        if (prof < 0 && -prof >= maxSingleDayLoss) { maxSingleDayLoss = -prof; maxLossDate = wd; }

        if (wd === toDate) profit1d += prof;
        if (wd >= date3Start && wd <= toDate) profit3d += prof;
        if (wd >= date7Start && wd <= toDate) profit7d += prof;

        if (cell) {
          lastDataDate = wd;
          lastDayProfit = prof;
        }
        seriesFull.push({
          d: wd,
          amt: cell?.amt ?? null, ad: cell?.ad ?? null, prof: cell?.prof ?? null,
          pr: amt > 0 && prof !== null ? r1(prof / amt * 100) : null,
          hasRow: !!cell
        });
      }

      /* 过滤规则（按预设门槛） */
      var minAd = Number(preset.minAd) || 0;
      var minAmount = Number(preset.minAmount) || 0;
      var includeNoAd = !!preset.includeNoAd;
      if (!opts.daily && !includeNoAd && totalAd <= 0) { skippedCount++; return; }
      if (!opts.daily && minAd > 0 && totalAd < minAd) { skippedCount++; return; }
      if (!opts.daily && minAmount > 0 && totalAmount < minAmount) { skippedCount++; return; }

      /* 连续亏损天数：
       *  - consecLossDays: 从窗口末尾（最近有数据的那天起往前）连续亏损的天数
       *  - maxConsecLossDays: 窗口内最长连续亏损天数
       */
      var consecLossDays = 0;
      var tailIdx = seriesFull.length - 1;
      /* 如果最后一天无任何数据行且最后有数据日在前一天，也看真实连续亏损；若末尾日直接亏损则直接累加 */
      for (var t = tailIdx; t >= 0; t--) {
        if (seriesFull[t].prof < 0) consecLossDays++;
        else if (seriesFull[t].hasRow || seriesFull[t].amt > 0 || seriesFull[t].ad > 0) break;
        else {
          /* 末尾完全空白天：如果已经开始计数则中断，还没开始计数允许回看1天防止报表还没出齐 */
          if (consecLossDays > 0 || tailIdx - t >= 1) break;
        }
      }
      var maxConsecLossDays = 0, curRun = 0;
      for (var m = 0; m < seriesFull.length; m++) {
        if (seriesFull[m].prof < 0) {
          curRun++;
          if (curRun > maxConsecLossDays) maxConsecLossDays = curRun;
        } else {
          curRun = 0;
        }
      }

      /* 稳定度：活跃天数比例、最高单日成交占比、日成交额变异系数 CV */
      var activeRatio = spanDays ? activeDays / spanDays : 0;
      var top1DayShare = totalAmount > 0 ? maxSingleDayAmount / totalAmount : 1;
      var avgDailyAmount = totalAmount / spanDays;
      var avgDailyProfit = totalProfit / spanDays;
      var avgDailyAd = totalAd / spanDays;
      var variance = 0;
      for (var s = 0; s < seriesFull.length; s++) {
        var diff = seriesFull[s].amt - avgDailyAmount;
        variance += diff * diff;
      }
      var stdAmt = Math.sqrt(variance / spanDays);
      var cvAmount = avgDailyAmount > 0 ? stdAmt / avgDailyAmount : 0;

      /* 走势：前半段 vs 后半段（至少 4 天才评） */
      var trend = "unknown";
      if (spanDays >= 4 && selected.rows===spanDays && !incomplete) {
        trend = "stable";
        var mid = Math.floor(spanDays / 2);
        var p1Amt = 0, p1Prof = 0, p2Amt = 0, p2Prof = 0;
        for (var u = 0; u < spanDays; u++) {
          if (u < mid) { p1Amt += seriesFull[u].amt; p1Prof += seriesFull[u].prof; }
          else { p2Amt += seriesFull[u].amt; p2Prof += seriesFull[u].prof; }
        }
        var a1 = p1Amt / mid, a2 = p2Amt / (spanDays - mid);
        var pr1 = p1Prof / mid, pr2 = p2Prof / (spanDays - mid);
        if (a1 >= 50 && a2 < a1 * 0.45) trend = "cliff_drop";
        else if (pr2 < pr1 - Math.max(10, Math.abs(pr1) * 0.25)) trend = "worsening";
        else if (pr2 > pr1 + Math.max(10, Math.abs(pr1) * 0.25)) trend = "improving";
      }

      var profitRate = totalAmount > 0 ? (totalProfit / totalAmount) * 100 : NaN;
      var adRate = totalAmount > 0 ? (totalAd / totalAmount) * 100 : NaN;
      var roi = totalAmount > 0 ? calcRoi(totalAmount, totalAd, totalProfit) : NaN;

      /* 历史调整记录与待办计划 */
      var rawRecs = recMap.get(lk) || [];
      var latestRecordDate = String(rawRecs[0]?.time || "").slice(0, 10);
      var recentRecs = rawRecs.filter(rc => rc.time && String(rc.time).slice(0, 10) <= toDate).slice(0, 3).map(function (rc) {
        var rDate = String(rc.time || "").slice(0, 10);
        var vd = opts.verdictFn ? opts.verdictFn(rc) : null;
        return {
          id: String(rc.id || ""),
          date: rDate,
          daysAgo: rDate ? Math.max(0, dayDiff(rDate, toDate)) : null,
          plan: rc.plan || "",
          item: rc.item || "",
          before: rc.before || "",
          after: rc.after || "",
          reason: rc.reason || "", next:rc.next||"", goal:rc.goal||"净利润",
          gstat: rc.gstat || "进行中",
          verdict: vd ? vd.t : ""
        };
      });
      var linkPlans = (planMap.get(lk) || []).map(function (pl) {
        return {
          item: pl.item || pl.plan || "调整",
          before: pl.before || "",
          after: pl.after || "",
          reviewBaseline: pl.reviewTask ? pl.reviewBaseline : undefined
        };
      });

      /* 命中硬规则标记 */
      var hitFlags = [];
      var hitConsec = consecLossDays > 0 && consecLossDays >= th.consecLossDays;
      var hit1d = lastDataDate===toDate && profit1d<0 && -profit1d>=th.bigLoss1d;
      var hit3d = covers3d && profit3d < 0 && -profit3d >= th.bigLoss3d;
      var hit7d = covers7d && profit7d < 0 && -profit7d >= th.bigLoss7d;
      if (hitConsec) hitFlags.push("consec_loss");
      if (hit1d) hitFlags.push("big_loss_1d");
      if (hit3d) hitFlags.push("big_loss_3d");
      if (hit7d) hitFlags.push("big_loss_7d");

      var minRequiredActiveDays = Math.max(2, Math.ceil(spanDays * th.minStableRatio));
      var isStableSales = selected.rows===spanDays && !incomplete &&
        activeDays >= minRequiredActiveDays &&
        top1DayShare <= th.maxTop1DayShare &&
        avgDailyAmount >= th.minDailyAmount &&
        trend !== "cliff_drop";

      var isHighProfit = !incomplete && !isNaN(profitRate) && profitRate > th.goodProfitRate && totalProfit > 0;
      if (isHighProfit && isStableSales) hitFlags.push("good_profit_stable");
      else if (isHighProfit && !isStableSales) hitFlags.push("fake_high_profit");

      var isUnstable =
        selected.rows===spanDays && !incomplete && ((activeDays > 0 && activeDays < minRequiredActiveDays && totalAd > 0) ||
        (cvAmount >= 1.15 && totalAd > 0) ||
        (top1DayShare > 0.72 && activeDays <= 2 && totalAd > 0) ||
        trend === "cliff_drop");
      if (isUnstable) hitFlags.push("unstable_sales");
      if (trend === "worsening") hitFlags.push("worsening");
      if (trend === "improving") hitFlags.push("improving");
      if (recentRecs.length && recentRecs[0].daysAgo != null && recentRecs[0].daysAgo <= 3) hitFlags.push("recent_adj");
      if (linkPlans.length) hitFlags.push("has_plan");

      /* 本地硬标准初筛分类（零 AI 成本也能先看，同时作为给 AI 的参考基准） */
      var localCategory = "watch";
      var localUrgency = 2;
      var localReason = "";
      var localAction = "";
      var bigLossHits = (hit1d ? 1 : 0) + (hit3d ? 1 : 0) + (hit7d ? 1 : 0);
      var recentAdjIn3d = recentRecs.length && recentRecs[0].daysAgo != null && recentRecs[0].daysAgo <= 3;
      var repeatedInvalid = recentRecs.slice(0, 2).filter(function (x) { return /无效/.test(x.verdict || ""); }).length >= 1;

      if (totalProfit>=0 && lossDays===0 && totalAd <= 0 && totalAmount < th.minDailyAmount) {
        localCategory = "ignore";
        localUrgency = 1;
        localReason = "无推广费且体量较小，优先度低。";
        localAction = "暂不投入精力，保持观察即可。";
      } else if (
        (hitConsec && (hit3d || hit7d)) ||
        (hit7d && (trend === "worsening" || repeatedInvalid || isUnstable)) ||
        (activeDays===0 && totalAmount===0 && totalAd>=th.bigLoss1d && totalProfit<0 && !incomplete && selected.orders===0 && !selected.refund)
      ) {
        localCategory = "stop";
        localUrgency = 5;
        localReason = [
          hitConsec ? ("连续亏损 " + consecLossDays + " 天") : "",
          hit7d ? ("近7日累亏 ¥" + r2(-profit7d)) : (hit3d ? ("近3日累亏 ¥" + r2(-profit3d)) : ""),
          hit1d ? ("单日最大亏 ¥" + r2(maxSingleDayLoss)) : "",
          isUnstable ? "且成交不稳定" : "",
          repeatedInvalid ? "且近期调整判定无效" : ""
        ].filter(Boolean).join("，") + "。";
        localAction = "先定位亏损扩大的日期，对照当天的扣退成交额、推广费和调整记录。";
      } else if (hitConsec || bigLossHits > 0 || opsData.persistent) {
        if (recentAdjIn3d && trend === "improving" && !hit7d) {
          localCategory = "watch";
          localUrgency = 3;
          localReason = "虽有亏损（" + consecLossDays + "天连亏/近3日¥" + r2(profit3d) + "），但 " + recentRecs[0].daysAgo + " 天前刚做过调整且亏损正在收窄。";
          localAction = "暂不二次大改，继续观察 2~3 天确认止血趋势。";
        } else {
          localCategory = "adjust";
          localUrgency = 4;
          localReason = [
            hitConsec ? ("连续亏损 " + consecLossDays + " 天") : "",
            hit7d ? ("近7日累亏 ¥" + r2(-profit7d)) : "",
            hit3d ? ("近3日累亏 ¥" + r2(-profit3d)) : "",
            hit1d ? ("单日最高亏 ¥" + r2(maxSingleDayLoss)) : ""
          ].filter(Boolean).join("，") + "。";
          localAction = "查看亏损开始时的成交与推广费变化，再核查最近一次调整。";
        }
      } else if (isHighProfit && isStableSales) {
        localCategory = "scale";
        localUrgency = 3;
        localReason = "利润率 " + r1(profitRate) + "%（>" + th.goodProfitRate + "%），" + activeDays + "/" + spanDays + " 天有成交，最高单日占比 " + Math.round(top1DayShare * 100) + "%，出单稳定。";
        localAction = "核对成交是否持续分布在多个日期，将稳定盈利的链接列为后续跟进对象。";
      } else if (isHighProfit && !isStableSales) {
        localCategory = "watch";
        localUrgency = 2;
        localReason = "利润率虽达 " + r1(profitRate) + "%，但仅 " + activeDays + "/" + spanDays + " 天有成交（最高单日占 " + Math.round(top1DayShare * 100) + "%，日均 ¥" + r2(avgDailyAmount) + "），属于偶发单拉高的虚假高利润率。";
        localAction = "暂不盲目拉升流量，继续观察出单连续性。";
      } else if (lossDays > 0 || isUnstable) {
        localCategory = "minor";
        localUrgency = 2;
        localReason = (lossDays > 0 ? ("区间内有 " + lossDays + " 天亏损（整体净利 ¥" + r2(totalProfit) + "）") : "整体未亏") + (isUnstable ? "，日成交波动偏大" : "") + "。";
        localAction = isUnstable ? "查看成交是否集中在少数日期，再观察下一期走势。" : "对照亏损日与相邻日期的成交和推广费。";
      } else {
        localCategory = "watch";
        localUrgency = 1;
        localReason = "整体盈利 ¥" + r2(totalProfit) + "（利润率 " + (isNaN(profitRate) ? "—" : r1(profitRate) + "%") + "），运行平稳但未达拉升门槛。";
        localAction = "保持当前设置继续观察。";
      }

      if (opsData.persistent) hitFlags.push('persistent');
      if (opsData.delta < 0) hitFlags.push('decline');
      if (incomplete) {
        localCategory = selected.profit<0 ? 'adjust':'watch';
        localReason = '关键字段不完整，先核查原表。';
        localAction = '核实缺失字段后再判断原因。';
      }
      const previousDay = seriesFull.at(-2), lastDay = seriesFull.at(-1);
      const afterAdjustmentWorse = !!(latestRecordDate >= earliestAdjustment && latestRecordDate >= fromDate && previousDay?.prof!=null && lastDay.prof!=null &&
        previousDay.d > latestRecordDate && lastDay.prof < 0 && lastDay.prof < previousDay.prof);
      if (afterAdjustmentWorse) hitFlags.push("after_adjustment");
      if (previousDay?.prof!=null && lastDay.prof!=null && lastDay.amt!=null && previousDay.amt!=null && previousDay.ad!=null && lastDay.amt < previousDay.amt && lastDay.ad > 0 && lastDay.ad >= previousDay.ad) hitFlags.push("sales_ad_change");
      digests.push({
        code:entry.code, productKey:lk, ops:opsData, incomplete, linkId: entry.linkId,
        title: entry.title || ("链接 " + entry.linkId),
        shop: entry.shop || Array.from(entry.shops)[0] || "",
        shops: Array.from(entry.shops),
        windowDays: spanDays,
        activeDays: activeDays,
        adDays: adDays,
        profitDays: profitDays,
        lossDays: lossDays,
        consecLossDays: consecLossDays,
        maxConsecLossDays: maxConsecLossDays,
        totalAmount: selected.amount,
        totalCost: selected.cost,
        totalProfit: selected.profit,
        totalGm: selected.gm,
        totalAd: selected.ad,
        profitRate: selected.profit===null || selected.amount===null || isNaN(profitRate) ? null : r1(profitRate),
        adRate: incomplete || isNaN(adRate) ? null : r1(adRate),
        roi: incomplete || isNaN(roi) ? null : roi,
        avgDailyAmount: r2(avgDailyAmount),
        avgDailyProfit: r2(avgDailyProfit),
        avgDailyAd: r2(avgDailyAd),
        profit1d: seriesFull.at(-1).prof,
        profit3d: r2(profit3d),
        profit7d: r2(profit7d),
        covers3d, covers7d,
        maxSingleDayLoss: r2(maxSingleDayLoss),
        maxLossDate,
        lastDataDate: lastDataDate,
        lastDayProfit: lastDayProfit==null?null:r2(lastDayProfit),
        activeRatio: r2(activeRatio),
        top1DayShare: r2(top1DayShare),
        cvAmount: r2(cvAmount),
        trend: trend,
        hitFlags: hitFlags,
        recentRecs: recentRecs,
        latestRecordDate,
        afterAdjustmentWorse,
        pendingPlans: linkPlans,
        dailySeries: seriesFull.slice(-14).map(function (x) {
          return { d: x.d.slice(5), date: x.d, hasRow: x.hasRow, amt: x.amt, ad: x.ad, prof: x.prof, pr: x.pr };
        }),
        localCategory: localCategory,
        localUrgency: localUrgency,
        localReason: localReason,
        localAction: localAction
      });
    });

    /* 默认按紧急度降序，再按亏损额/成交额排序 */
    digests.sort(function (a, b) {
      if (b.localUrgency !== a.localUrgency) return b.localUrgency - a.localUrgency;
      if (a.totalProfit !== b.totalProfit) return a.totalProfit - b.totalProfit;
      return b.totalAmount - a.totalAmount;
    });

    const unmatched=unassigned.filter(row=>row.date>=fromDate);
    const unassignedProfit=unmatched.every(row=>Number.isFinite(row.profit))?r2(unmatched.reduce((sum,row)=>sum+row.profit,0)):null;
    return {
      scope: {
        unassignedRows:unmatched.length,unassignedProfit,
        latestDate: maxDate,
        requestedDays: days,
        fromDate: fromDate,
        toDate: toDate,
        windowDays: spanDays,
        totalRows: windowRowCount,
        reportDays,
        totalLinks: digests.length,
        skippedCount: skippedCount,
        incompleteCount, invalidRows,
        shops: shopSet ? Array.from(shopSet) : []
      },
      digests: digests
    };
  }

  const REVIEW_FOCUS = {
    sales_ad: "对照扣退成交额与推广费，定位亏损开始或扩大的日期。",
    adjustment: "把最近一次调整与调整后的逐日利润放在一起，核查变化从哪天开始。",
    stability: "核对成交是否集中在少数日期，再用后续报表复查成交和利润的持续性。",
    observe: "对照后续报表的净利润和成交走势，观察变化能否持续。"
  };

  function observationKey(d, scope, preset) {
    return JSON.stringify([preset.id, scope.requestedDays, (scope.shops || []).slice().sort(), d.shops.slice().sort(), d.linkId.toLowerCase()]);
  }
  function observationBaseline(d, scope, preset) {
    return { key: observationKey(d, scope, preset), date: scope.toDate, thresholds: [preset.thresholds.consecLossDays, preset.thresholds.bigLoss1d, preset.thresholds.bigLoss3d, preset.thresholds.bigLoss7d].join("/"),
      profit3d: d.covers3d ? d.profit3d : null, profit7d: d.covers7d ? d.profit7d : null, profit1d: d.lastDataDate === scope.toDate ? d.profit1d : null,
      flags: d.hitFlags.filter(key => key.startsWith("big_loss_") || key === "consec_loss") };
  }

  // 事实、区间和金额取自本次报表。模型可以选择证据、核查方向及一条已有习惯。
  function reviewLink(d, scope, preset, model, habits, observation) {
    const t = preset.thresholds, flags = new Set(d.hitFlags), facts = new Map();
    if (flags.has("big_loss_3d")) facts.set("big_loss_3d", `近3日净亏 ¥${-d.profit3d}，达到方案亏损线 ¥${t.bigLoss3d}。`);
    if (flags.has("big_loss_7d")) facts.set("big_loss_7d", `近7日净亏 ¥${-d.profit7d}，达到方案亏损线 ¥${t.bigLoss7d}。`);
    if (flags.has("big_loss_1d")) facts.set("big_loss_1d", `${scope.toDate} 单日净亏 ¥${-d.profit1d}，达到方案亏损线 ¥${t.bigLoss1d}。`);
    if (flags.has("consec_loss")) facts.set("consec_loss", `截至 ${d.lastDataDate} 已连续亏损 ${d.consecLossDays} 天，方案标准为 ${t.consecLossDays} 天。`);
    const prev = d.dailySeries.at(-2), last = d.dailySeries.at(-1);
    if (d.afterAdjustmentWorse) facts.set("after_adjustment", `${d.latestRecordDate} 调整后，经营利润从 ${prev.d} 的 ¥${prev.prof} 降至 ${last.d} 的 ¥${last.prof}。`);
    if (flags.has("sales_ad_change")) facts.set("sales_ad_change", `${prev.d} 至 ${last.d} 扣退成交额从 ¥${prev.amt} 降至 ¥${last.amt}，同期推广费${prev.ad === last.ad ? `持平于 ¥${last.ad}` : `从 ¥${prev.ad} 升至 ¥${last.ad}`}。`);
    if (flags.has("good_profit_stable")) facts.set("good_profit_stable", `区间利润率 ${d.profitRate}%（方案盈利线 ${t.goodProfitRate}%），${d.activeDays}/${d.windowDays} 天有成交，达到稳定盈利标准。`);
    if (flags.has("fake_high_profit")) facts.set("fake_high_profit", `区间利润率 ${d.profitRate}%，成交稳定性尚未达到方案标准。`);
    if (d.trend === "worsening") facts.set("worsening", "区间后半段的日均净利润低于前半段。");
    if (d.trend === "improving") facts.set("improving", "区间后半段的日均净利润高于前半段。");
    if (d.trend === "cliff_drop") facts.set("cliff_drop", "区间后半段的日均扣退成交额明显低于前半段。");
    if (d.ops?.persistent) facts.set('persistent','近7/14天存在多日累计亏损。');
    if (d.ops?.delta<0) facts.set('decline','完整七天较上期少赚 ¥'+(-d.ops.delta)+'。');
    const money = value => value==null?'缺失':'¥'+value;
    facts.set('period_profit','区间经营利润 '+money(d.totalProfit)+'，推广费 '+money(d.totalAd)+'。');

    const severe = d.hitFlags.some(key => key.startsWith("big_loss_"));
    const baseline = observationBaseline(d, scope, preset);
    const comparable = b => b?.key === baseline.key && Array.isArray(b.flags) && b.date <= scope.toDate && (!d.latestRecordDate || b.date >= d.latestRecordDate);
    const hasWatch = comparable(observation);
    const prior = [observation, ...d.pendingPlans.map(p => p.reviewBaseline)].filter(comparable).sort((a, b) => b.date.localeCompare(a.date) || (b.at || 0) - (a.at || 0))[0];
    const periods = [["profit1d", "单日", t.bigLoss1d], ["profit3d", "近3日", t.bigLoss3d], ["profit7d", "近7日", t.bigLoss7d]];
    const change = prior && periods.find(([key, , limit]) => Number.isFinite(prior[key]) && Number.isFinite(baseline[key]) && baseline[key] < 0 && r2(prior[key] - baseline[key]) >= Math.max(0.01, limit));
    const escalated = !!prior && ((prior.thresholds === baseline.thresholds && baseline.flags.some(k => !prior.flags.includes(k))) || !!change);
    if (escalated) facts.set("review_change", change ? `与 ${prior.date} 跟进时相比，${change[1]}经营利润从 ¥${prior[change[0]]} 降至 ¥${baseline[change[0]]}。` : `与 ${prior.date} 跟进时相比，本次新增命中${baseline.flags.filter(k => !prior.flags.includes(k)).map(k => FLAG_META[k].label).join("、")}。`);
    const pending = d.pendingPlans.length > 0;
    const recent = flags.has("recent_adj") || d.latestRecordDate > scope.toDate;
    const watching = !escalated && (hasWatch || (recent && !d.afterAdjustmentWorse));
    const stable = flags.has("good_profit_stable") && !severe && !d.afterAdjustmentWorse;
    const unhandled = flags.has("consec_loss") && !pending && !watching &&
      (!d.latestRecordDate || d.latestRecordDate < shiftDate(d.lastDataDate, 1 - d.consecLossDays));
    let category = model?.category || d.localCategory;
    if (!model?._userFixed && ((category === "scale" && !stable) || (["stop", "adjust"].includes(category) && !d.lossDays))) category = d.localCategory;
    const lossWorsening = d.totalProfit < 0 && ["worsening", "cliff_drop"].includes(d.trend);
    const attention = escalated || (!watching && !pending &&
      (d.afterAdjustmentWorse || severe || unhandled || stable || lossWorsening || ["stop", "adjust"].includes(category)));
    const urgency = model?.urgency || d.localUrgency;
    const rank = escalated ? 0 : watching || pending ? 5 : d.afterAdjustmentWorse ? 0 : severe ? 1 : unhandled ? 2 : stable ? 4 : 3;
    const evidence = new Set();
    if (severe) evidence.add(facts.keys().next().value);
    if (escalated) evidence.add("review_change");
    for (const k of model?.evidenceKeys || []) if (facts.has(k)) evidence.add(k);
    if (d.afterAdjustmentWorse) evidence.add("after_adjustment");
    if (flags.has("sales_ad_change")) evidence.add("sales_ad_change");
    for (const k of facts.keys()) evidence.add(k);
    const reason = [...evidence].slice(0, 3).map(k => facts.get(k)).join("");
    let focus = model?.focus;
    if (!Object.hasOwn(REVIEW_FOCUS, focus) || (focus === "adjustment" && !d.recentRecs.length)) {
      focus = watching ? "observe" : d.afterAdjustmentWorse ? "adjustment" : stable || flags.has("fake_high_profit") ? "stability" : "sales_ad";
    }
    const habit = model?.habitId ? habits.find(h => h.id === model.habitId) : null;
    const reference = `${scope.fromDate} 至 ${scope.toDate} 平衡投产（盈亏参考）${d.roi == null ? "暂无可用值" : d.roi.toFixed(2)}`;
    let action = REVIEW_FOCUS[focus];
    if (focus === "sales_ad" && flags.has("sales_ad_change")) action = `先查 ${last.date} 的成交回落，核对当天推广花费是否仍有成交支撑，再决定是否收紧投放。`;
    if (focus === "stability" && stable) action = "核对盈利是否来自多个成交日。后续报表若继续稳定，可列为扩大投放的候选。";
    return { severe, escalated, escalationLabel: change ? "跟进后亏损扩大" : "新增亏损信号", watching, hasWatch, pending, stable, unhandled, attention, rank, urgency, category, reason,
      facts: [...facts.values()], evidenceKeys: [...facts.keys()], selectedFacts: [...new Set(model?.evidenceKeys || [])].map(k => facts.get(k)).filter(Boolean), action, reference, habit, baseline };
  }

  /* ---------------- 第三本档案：历史实战画像自动统计 ---------------- */
  function buildActionStats(records, verdictFn) {
    var list = Array.isArray(records) ? records : [];
    var summary = { total: list.length, up: 0, down: 0, flat: 0, watch: 0, no: 0 };
    var byCombo = new Map();
    var recentExamples = [];

    var sorted = list.slice().sort(function (a, b) {
      return String(b.time || "").localeCompare(String(a.time || ""));
    });

    sorted.forEach(function (r) {
      var vd = verdictFn ? verdictFn(r) : { k: "no", t: "无数据" };
      var k = vd && vd.k ? vd.k : "no";
      if (k in summary) summary[k]++;
      else summary.no++;

      var comboKey = (r.platform || "未知") + " · " + (r.item || r.plan || "其他调整");
      var st = byCombo.get(comboKey);
      if (!st) { st = { name: comboKey, total: 0, up: 0, down: 0, flat: 0, watch: 0 }; byCombo.set(comboKey, st); }
      st.total++;
      if (k === "up") st.up++;
      else if (k === "down") st.down++;
      else if (k === "flat") st.flat++;
      else if (k === "watch") st.watch++;

      if (recentExamples.length < 12) {
        recentExamples.push({
          date: String(r.time || "").slice(0, 10),
          platform: r.platform || "",
          item: r.item || r.plan || "",
          change: (r.before || r.after) ? ((r.before || "—") + "→" + (r.after || "—")) : "",
          reason: String(r.reason || "").slice(0, 40),
          verdict: vd ? vd.t : ""
        });
      }
    });

    var topActions = Array.from(byCombo.values())
      .map(function (st) {
        var judged = st.up + st.down + st.flat;
        return Object.assign({}, st, {
          judged: judged,
          winRate: judged > 0 ? Math.round(st.up / judged * 100) : null
        });
      })
      .sort(function (a, b) { return b.total - a.total; })
      .slice(0, 12);

    return { summary: summary, topActions: topActions, recentExamples: recentExamples };
  }

  /* ---------------- 构造给 AI 的精炼提示词 ---------------- */
  function compactDigestForPrompt(d, maskShop, shopAliasMap) {
    const daily = d.dailySeries || [];
    var shopTxt = d.shop || "";
    if (maskShop && shopTxt) {
      if (!shopAliasMap[shopTxt]) shopAliasMap[shopTxt] = "店铺#" + (Object.keys(shopAliasMap).length + 1);
      shopTxt = shopAliasMap[shopTxt];
    }
    var out = {
      linkId: d.linkId,
      title: String(d.title || "").slice(0, 32),
      shop: shopTxt,
      days: d.activeDays + "/" + d.windowDays,
      amt: d.totalAmount,
      ad: d.totalAd,
      prof: d.totalProfit,
      pr: d.profitRate,
      breakEvenRoi: d.roi,
      consecLoss: d.consecLossDays,
      lossDays: d.lossDays,
      p1d: daily.at(-1)?.hasRow ? d.profit1d : null,
      p3d: d.covers3d ? d.profit3d : null,
      p7d: d.covers7d ? d.profit7d : null,
      max1dLoss: d.maxSingleDayLoss, maxLossDate:d.maxLossDate,
      top1Share: d.top1DayShare,
      cv: d.cvAmount,
      trend: d.trend,
      flags: d.hitFlags,
      afterAdjustmentWorse: d.afterAdjustmentWorse,
      localPre: d.localCategory,
      daily: daily.slice(-7).map(function (x) { return x.hasRow ? x.d + ":额" + x.amt + "/费" + x.ad + "/利" + x.prof : x.d + ":无报表行"; })
    };
    if (d.ops?.stage === "新品" || d.ops?.stage === "可能为新品") out.stage="可能为新品";
    if (d.recentRecs && d.recentRecs.length) {
      out.recs = d.recentRecs.map(function (r) {
        return r.date + "(" + r.daysAgo + "天前) " + (r.item || r.plan) + " " + (r.before || "") + "→" + (r.after || "") + (r.verdict ? " [" + r.verdict + "]" : "");
      });
    }
    if (d.pendingPlans && d.pendingPlans.length) {
      out.pendingPlans = d.pendingPlans.map(function (p) { return p.item + ":" + p.before + "→" + p.after; });
    }
    return out;
  }

  function buildBatchPrompt(batchDigests, ctx) {
    var preset = ctx.preset || defaultProfile().presets[0];
    var th = normThresholds(preset.thresholds);
    var habits = (ctx.habits || []).map(function (h) { return h.id + " · " + h.text; });
    var recentFb = (ctx.feedback || []).slice(0, 12).map(function (f) {
      if (f.type === "plan_diff") {
        return "- 待办草案修改（" + f.linkId + "）：原建议「" + (f.aiSuggestion || "") + "」，用户计划「" + (f.userActual || "") + "」。实际执行以台账为准。";
      }
      return "- 分类纠偏（" + f.linkId + "）：AI判为「" + (f.aiCategory || "") + "」，老板改为「" + (f.userCategory || "") + "」，理由：" + (f.userNote || "未填");
    });
    var stats = ctx.actionStats && ctx.actionStats.topActions ? ctx.actionStats.topActions.slice(0, 6).map(function (a) {
      return a.name + "（" + a.total + "次" + (a.winRate != null ? "，有效率" + a.winRate + "%" : "") + "）";
    }) : [];

    var shopAliasMap = {};
    var compact = batchDigests.map(function (d) { return compactDigestForPrompt(d, !!ctx.maskShop, shopAliasMap); });

    var sys = [
      "按报表与用户规则检索、分类、排序。breakEvenRoi 是本区间盈亏平衡参考。实际投产、日限额、出价和应调幅度均无报表依据，禁止推断或开具参数。只选择本链接有证据的核查方向。",
      "未标注阶段时按常规成熟商品处理，输出不要标注商品阶段。只有 stage 明确为“可能为新品”时，才提及可能为新品并按新品测款规则分析。",
      "严格遵守以下 6 个固定分类 key（只能填这 6 个英文 key 之一）：",
      CATEGORIES.map(function (c) { return "- " + c.key + "（" + c.label + "）：" + c.desc; }).join("\n"),
      "",
      "【一、硬标准红线（程序已预计算精确数值，请严格尊重，勿自己重算出错）】",
      "- 持续亏损：连续亏损 ≥ " + th.consecLossDays + " 天",
      "- 大额亏损：单日亏 ≥ ¥" + th.bigLoss1d + "，或近3日累亏 ≥ ¥" + th.bigLoss3d + "，或近7日累亏 ≥ ¥" + th.bigLoss7d,
      "- 盈利良好：利润率 > " + th.goodProfitRate + "%，且必须满足稳定成交（活跃天数占比 ≥ " + Math.round(th.minStableRatio * 100) + "%，最高单日占比 ≤ " + Math.round(th.maxTop1DayShare * 100) + "%，日均成交 ≥ ¥" + th.minDailyAmount + "）。若 flags 含 fake_high_profit，说明是偶发单拉高的虚假高利润率，严禁归为 scale。",
      preset.customPrompt ? ("- 当前方案补充要求：" + preset.customPrompt) : "",
      "",
      habits.length ? ("【二、按已保存习惯选择核查方向和优先次序。盈亏、稳定性和数值以当前方案的报表证据为准】\n" + habits.join("\n")) : "",
      recentFb.length ? ("【三、老板近期纠偏与修改记录（避免重复犯同样误判）】\n" + recentFb.join("\n")) : "",
      stats.length ? ("【四、老板历史常用有效手法】\n" + stats.join("；")) : "",
      "",
      "【输出要求】",
      "必须严格只返回一个 JSON 对象（不要任何多余说明或 Markdown 包裹），格式如下：",
      '{"items":[{"linkId":"原样返回linkId","category":"stop|adjust|minor|watch|scale|ignore","urgency":4,"evidenceKeys":["big_loss_3d"],"focus":"sales_ad","habitId":""}]}',
      "evidenceKeys 从本链接的亏损、稳定性、走势或调整标记中选择，也可选 period_profit；sales_ad_change 表示成交下滑同时推广费持平或增加。focus 取 sales_ad（成交与推广费）、adjustment（调整后走势）、stability（成交稳定性）、observe（观察）。habitId 仅填写实际影响判断的已有习惯 ID。具体数值由插件从本地报表引用。",
      "要求：输入有几个链接，items 就必须返回几个，不能漏掉任何一个 linkId；用通俗运营大白话，不要空泛套话。"
    ].filter(Boolean).join("\n");

    var user = "统计区间：" + (ctx.scope ? (ctx.scope.fromDate + " ~ " + ctx.scope.toDate + "，共" + ctx.scope.windowDays + "天") : "近期") +
      "\n分析方案：" + preset.name +
      "\n以下是本批 " + compact.length + " 个链接的体检数据（JSON）：\n" + JSON.stringify(compact);

    return {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: user }
      ]
    };
  }

  /* 构造「AI 提炼习惯与规则优化建议」提示词 */
  function buildHabitOptimizePrompt(profile, actionStats, userNote) {
    var preset = profile.presets.find(function (p) { return p.id === profile.activePresetId; }) || profile.presets[0];
    var sys = [
      "你是电商投放策略复盘顾问。请根据老板当前的硬标准、操盘习惯、人工纠偏日志（feedback）以及历史调整有效率统计（actionStats），提炼一份精准、克制、可落地的「规则与操盘习惯修改建议单」。",
      "原则：",
      "1. 只提炼有真实依据的改动，不要为了改而改；每条习惯便签控制在 25~70 字，清晰可执行；",
      "2. 严格只输出一个 JSON 对象，不要 Markdown 包裹：",
      '{"title":"建议单标题","note":"1~2句话说明发现了什么规律","ruleUpdates":{"presetId":"' + preset.id + '","thresholdsPatch":{},"customPromptAppend":"","addHabits":["新增习惯1"],"removeHabitIds":[]}}',
      "thresholdsPatch 中只放需要改动的键（可选键：consecLossDays, bigLoss1d, bigLoss3d, bigLoss7d, goodProfitRate, minStableRatio, maxTop1DayShare, minDailyAmount），不改则留空对象 {}。"
    ].join("\n");

    var payload = {
      activePreset: { id: preset.id, name: preset.name, thresholds: preset.thresholds, customPrompt: preset.customPrompt },
      currentHabits: profile.habits || [],
      feedbackLog: (profile.feedback || []).slice(0, 40),
      actionStats: actionStats || {},
      bossExtraInstruction: userNote || ""
    };

    return {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: "请复盘以下档案并给出规则优化建议单：\n" + JSON.stringify(payload, null, 2) }
      ]
    };
  }

  /* 容错 JSON 提取：兼容 ```json ... ``` 或首尾夹杂说明文字 */
  function extractJson(text) {
    var s = String(text || "").trim();
    if (!s) throw new Error("返回内容为空");
    /* 去掉 <think>...</think> 思考段（兼容 DeepSeek-R1 等推理模型） */
    s = s.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    try { return JSON.parse(s); } catch (_) {}
    var m = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (m && m[1]) {
      try { return JSON.parse(m[1].trim()); } catch (_) {}
    }
    var firstBrace = s.indexOf("{");
    var firstArr = s.indexOf("[");
    var start = -1, openCh = "{", closeCh = "}";
    if (firstArr >= 0 && (firstBrace < 0 || firstArr < firstBrace)) {
      start = firstArr; openCh = "["; closeCh = "]";
    } else if (firstBrace >= 0) {
      start = firstBrace;
    }
    if (start >= 0) {
      var end = s.lastIndexOf(closeCh);
      if (end > start) {
        try { return JSON.parse(s.slice(start, end + 1)); } catch (_) {}
      }
    }
    throw new Error("无法从回复中解析出 JSON（开头：" + s.slice(0, 100) + "）");
  }

  function normalizePlanSuggestions(plans) {
    const links = new Map();
    for (const p of Array.isArray(plans) ? plans : []) {
      const id = String(p?.linkId || "").trim();
      if (id) links.set(id.toLowerCase(), {linkId: id});
    }
    return [...links.values()];
  }

  function normalizeDiagnosisItems(parsed) {
    var arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.items) ? parsed.items : []);
    var out = [];
    arr.forEach(function (it) {
      if (!it || typeof it !== "object") return;
      var id = String(it.linkId || it.id || "").trim();
      if (!id) return;
      var cat = String(it.category || "").trim().toLowerCase();
      if (!Object.hasOwn(CAT_MAP, cat)) return;
      var urg = Math.max(1, Math.min(5, Math.round(Number(it.urgency) || (cat === "stop" ? 5 : cat === "adjust" ? 4 : cat === "scale" ? 3 : 2))));
      var item = {
        linkId: id,
        category: cat,
        urgency: urg,
        focus: Object.hasOwn(REVIEW_FOCUS, it.focus) ? it.focus : "",
        evidenceKeys: Array.isArray(it.evidenceKeys) ? it.evidenceKeys.filter(k => typeof k === "string").slice(0, 4) : [],
        habitId: typeof it.habitId === "string" ? it.habitId : ""
      };
      out.push(item);
    });
    return {
      summary: (!Array.isArray(parsed) && parsed && parsed.summary) ? String(parsed.summary).trim() : "",
      items: out
    };
  }

  /* 将用户勾选中批准的规则建议应用到 profile（纯函数，返回新 profile） */
  function applyRuleUpdates(profile, updates, selectedKeys) {
    var next = ensureProfile(JSON.parse(JSON.stringify(profile)));
    if (!updates || typeof updates !== "object") return next;
    var now = Date.now();
    var iso = new Date(now).toISOString();
    var targetId = updates.presetId || next.activePresetId;
    var preset = next.presets.find(function (p) { return p.id === targetId; }) || next.presets[0];

    var allow = function (tag) { return !selectedKeys || selectedKeys.has(tag); };

    if (preset && updates.thresholdsPatch && typeof updates.thresholdsPatch === "object") {
      var changedPreset = false;
      Object.keys(updates.thresholdsPatch).forEach(function (k) {
        if (!(k in DEFAULT_THRESHOLDS)) return;
        if (!allow("th:" + k)) return;
        var val = Number(updates.thresholdsPatch[k]);
        if (isFinite(val) && val >= 0) {
          preset.thresholds[k] = val;
          changedPreset = true;
        }
      });
      preset.thresholds = normThresholds(preset.thresholds);
      if (changedPreset) preset.updatedAt = now;
    }

    if (preset && updates.customPromptAppend && allow("prompt:append")) {
      var addTxt = String(updates.customPromptAppend).trim();
      if (addTxt && (!preset.customPrompt || preset.customPrompt.indexOf(addTxt) < 0)) {
        preset.customPrompt = preset.customPrompt ? (preset.customPrompt.trim() + "\n" + addTxt) : addTxt;
        preset.updatedAt = now;
      }
    }

    if (Array.isArray(updates.addHabits)) {
      updates.addHabits.forEach(function (h, idx) {
        if (!allow("addHabit:" + idx)) return;
        var text = typeof h === "string" ? h.trim() : String((h && h.text) || "").trim();
        if (!text) return;
        if (next.habits.some(function (old) { return old.text === text; })) return;
        next.habits.push({
          id: "h_" + now.toString(36) + "_" + idx + "_" + Math.random().toString(36).slice(2, 5),
          text: text,
          source: "ai_approved",
          createdAt: iso,
          updatedAt: now
        });
      });
    }

    if (Array.isArray(updates.removeHabitIds)) {
      var rmSet = new Set();
      updates.removeHabitIds.forEach(function (id, idx) {
        if (!allow("rmHabit:" + idx)) return;
        if (id) rmSet.add(String(id));
      });
      if (rmSet.size) {
        next.habits = next.habits.filter(function (h) { return !rmSet.has(String(h.id)); });
        rmSet.forEach(function (id) { next.deletedHabitIds[id] = now; });
      }
    }

    next.updatedAt = now;
    return next;
  }

  var api = {
    CATEGORIES: CATEGORIES,
    REVIEW_FOCUS,
    CAT_MAP: CAT_MAP,
    FLAG_META: FLAG_META,
    DEFAULT_THRESHOLDS: DEFAULT_THRESHOLDS,
    THRESHOLD_LABELS: THRESHOLD_LABELS,
    defaultProfile: defaultProfile,
    ensureProfile: ensureProfile,
    normThresholds: normThresholds,
    buildLinkDigests: buildLinkDigests,
    observationKey,
    reviewLink,
    buildActionStats: buildActionStats,
    buildBatchPrompt: buildBatchPrompt,
    compactDigestForPrompt,
    buildHabitOptimizePrompt: buildHabitOptimizePrompt,
    extractJson: extractJson,
    normalizeDiagnosisItems: normalizeDiagnosisItems,
    normalizePlanSuggestions,
    applyRuleUpdates: applyRuleUpdates,
    calcRoi: calcRoi,
    r2: r2,
    r1: r1
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.__aiCore = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
