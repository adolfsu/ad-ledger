/* 投放利润看板 · AI 诊断与本地 Agent 接口界面（仅扩展版）
 * 依赖：window.__board（由 index.html 桥接）与 window.__aiCore（纯算法与三本档案核心）
 * 规范：严格遵守 MV3 CSP（无内联事件、无 eval）；字号仅用 --fs-xs/sm/md/lg/xl；色板复用主站浅/深主题变量。
 */
(function () {
  "use strict";
  if (!window.chrome || !chrome.runtime || !chrome.runtime.sendMessage) return;

  var PROFILE_KEY = "adlog_ai_profile_v1";
  var CACHE_KEY = "adledger_ai_cache_v1";
  var SEEN_EXT_KEY = "adledger_ext_seen_v1";
  const WATCH_KEY = "adledger_review_watch_v1";
  const SCOPE_KEY = "adledger_agent_scope_v1";
  let scopeToRestore = null;

  var PROVIDERS = [
    { id: "deepseek",      name: "DeepSeek（推荐）",      baseUrl: "https://api.deepseek.com/v1",                                 model: "deepseek-chat" },
    { id: "qwen",          name: "通义千问（阿里云）",     baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",           model: "qwen-plus" },
    { id: "volc",          name: "豆包（火山方舟）",       baseUrl: "https://ark.cn-beijing.volces.com/api/v3",                    model: "" },
    { id: "moonshot",      name: "Kimi（月之暗面）",       baseUrl: "https://api.moonshot.cn/v1",                                  model: "moonshot-v1-8k" },
    { id: "zhipu",         name: "智谱 GLM",              baseUrl: "https://open.bigmodel.cn/api/paas/v4",                        model: "glm-4-plus" },
    { id: "gemini_compat", name: "Gemini（OpenAI兼容）",   baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",     model: "gemini-2.5-flash" },
    { id: "ollama",        name: "本地 Ollama（免Key）",   baseUrl: "http://127.0.0.1:11434/v1",                                   model: "qwen2.5:14b" },
    { id: "custom",        name: "自定义 / 中转站",        baseUrl: "",                                                            model: "" }
  ];

  var QUICK_CORRECTIONS = [
    "偶发成交不算稳定",
    "刚调完还在观察期",
    "新品测款允许小亏",
    "高客单亏损线偏严",
    "转化断崖应尽早止损",
    "利润稳健适合放量"
  ];

  var board = null;
  var core = null;
  var mounted = false;
  let reportView, workbench, libraryReady = false;

  var state = {
    profile: null,
    aiCfg: null,
    bridgeCfg: null,
    bridgeOnline: false,
    bridgeHealth: null,
    daysOverride: null,      // null 表示跟随当前预设天数；0 表示全部
    shops: new Set(),
    bucket: "all",
    keyword: "",
    sortBy: "urgency",       // urgency | loss | profitRate | amount
    scope: null,
    digests: [],
    digestMap: new Map(),
    actionStats: null,
    observations: {},
    revision: 0,
    /* 当前诊断的来源、时间、方案与逐链接分类。 */
    activeResult: null,
    cacheMap: {},            // cacheKey -> serialized result
    localFixes: {},          // cacheKey -> { [linkIdLower]: fixedItem }，保留本地初筛模式下的人工纠偏
    extDiagnosis: null,      // 本地接口拉到的待查看外部诊断
    extProposals: [],        // 本地接口拉到的待审核建议单
    seenDiagId: "",
    running: false,
    runId: "",
    runToken: 0,
    editingFeedbackLink: "", // 当前展开纠偏条的 linkId
    pendingPlanTrack: null   // { linkId, category, suggestedItem, suggestedBefore, suggestedAfter, suggestedReason, suggestedNext, at }
  };

  /* ---------------- 基础工具 ---------------- */
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (m) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m];
    });
  }
  function send(type, payload) {
    return new Promise(function (resolve) {
      var msg = Object.assign({ type: type }, payload || {});
      try {
        chrome.runtime.sendMessage(msg, function (r) {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, msg: chrome.runtime.lastError.message });
            return;
          }
          resolve(r || { ok: false, msg: "后台没有响应" });
        });
      } catch (e) {
        resolve({ ok: false, msg: String((e && e.message) || e) });
      }
    });
  }
  function storageGet(keys) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(keys, function (kv) {
          void chrome.runtime.lastError;
          resolve(kv || {});
        });
      } catch (_) { resolve({}); }
    });
  }
  function storageSet(obj) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.set(obj, function () {
          void chrome.runtime.lastError;
          resolve(true);
        });
      } catch (_) { resolve(false); }
    });
  }
  function fmtMoney(n) {
    if (n == null || isNaN(Number(n))) return "—";
    var v = Number(n);
    var sign = v < 0 ? "-" : "";
    return sign + "¥" + Math.abs(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtTime(ts) {
    if (!ts) return "";
    var d = new Date(ts);
    if (isNaN(d.getTime())) return "";
    var p = function (x) { return (x < 10 ? "0" : "") + x; };
    return (d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function toast(msg, opt) {
    if (board && board.toast) board.toast(msg, opt);
  }
  function activePreset() {
    var p = state.profile;
    return p.presets.find(function (x) { return x.id === p.activePresetId; }) || p.presets[0];
  }
  function effectiveDays() {
    if (state.daysOverride !== null) return state.daysOverride;
    return Number(activePreset().days ?? 7);
  }
  function tableFingerprint() {
    return window.__reports.tableFingerprint(board?.getTableMeta(),board?.getRows());
  }
  function currentCacheKey() {
    const habits = state.profile.habits.map(h => [h.id, h.updatedAt || h.createdAt]);
    return JSON.stringify([tableFingerprint(), activePreset().id, activePreset().updatedAt, effectiveDays(), [...state.shops].sort(), board.getWinDays(), habits]);
  }
  function pendingDiagnosis() {
    const ext = state.extDiagnosis;
    if (!ext?.id || externalId(ext) === state.seenDiagId || !sameAnalysisVersion(ext) || (ext.presetId && ext.presetId !== activePreset().id)) return false;
    return ext.scopeKey ? ext.scopeKey === currentCacheKey() : ext.at >= (board.getTableMeta()?.at || 0);
  }
  function externalId(ext) { return JSON.stringify([ext.scopeKey || "", window.__reports.agentName(ext.agent).toLowerCase(), String(ext.id)]); }
  function sameAnalysisVersion(report) {
    const h = state.bridgeHealth;
    return !report.analysisVersion || h?.scopeKey !== currentCacheKey() || !h.analysisVersion || report.analysisVersion === h.analysisVersion;
  }
  function configuredAi(cfg) {
    return cfg?.baseUrl && cfg.model && (cfg.hasKey || cfg.provider === "ollama" || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(cfg.baseUrl));
  }

  async function ensureHostPermission(rawUrl) {
    var origin;
    try {
      var u = new URL(rawUrl);
      if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return true;
      origin = u.origin + "/*";
    } catch (_) { return true; }
    try {
      var has = await chrome.permissions.contains({ origins: [origin] });
      if (has) return true;
      return await chrome.permissions.request({ origins: [origin] });
    } catch (_) { return true; }
  }

  /* ---------------- 持久化：档案与缓存 ---------------- */
  async function loadProfile() {
    var kv = await storageGet([PROFILE_KEY, CACHE_KEY, SEEN_EXT_KEY, WATCH_KEY, SCOPE_KEY]);
    scopeToRestore = kv[SCOPE_KEY];
    var raw = null;
    try { raw = kv[PROFILE_KEY] ? JSON.parse(kv[PROFILE_KEY]) : null; } catch (_) {}
    state.profile = core.ensureProfile(raw);
    if (!kv[PROFILE_KEY]) {
      await storageSet({ [PROFILE_KEY]: JSON.stringify(state.profile) });
    }
    try { state.cacheMap = kv[CACHE_KEY] && typeof kv[CACHE_KEY] === "object" ? kv[CACHE_KEY] : {}; } catch (_) { state.cacheMap = {}; }
    state.seenDiagId = String(kv[SEEN_EXT_KEY] || "");
    state.observations = kv[WATCH_KEY] || {};
  }

  async function saveProfile(triggerBridge) {
    state.profile.updatedAt = Date.now();
    await storageSet({ [PROFILE_KEY]: JSON.stringify(state.profile) });
    if (triggerBridge !== false) scheduleBridgePush("profile");
  }

  function reportSnapshot() {
    return { scopeKey: currentCacheKey(), meta: board.getTableMeta(), scope: state.scope, digests: state.digests,
      activePreset: activePreset(), aiProfile: state.profile, analysisVersion: state.bridgeHealth?.scopeKey === currentCacheKey() ? state.bridgeHealth.analysisVersion : "" };
  }

  async function saveResultToCache(resObj, correction) {
    if (!resObj || resObj.source === "local") return;
    var key = currentCacheKey();
    var itemsArr = [];
    resObj.items.forEach(function (v) { itemsArr.push(v); });
    if (!correction) {
      resObj.id ||= crypto.randomUUID();
      const stored = await reportView.save(window.__reports.freeze({...resObj, scopeKey:key}, reportSnapshot()));
      if (stored && stored.at !== resObj.at) return {duplicate:true};
    }
    state.cacheMap[key] = {
      id: resObj.id || "", provider: resObj.provider || "",
      source: resObj.source,
      agent: resObj.agent || "",
      at: resObj.at || Date.now(),
      analysisVersion: resObj.analysisVersion || "",
      presetId: resObj.presetId || activePreset().id,
      items: itemsArr
    };
    /* 最多留最近 8 份缓存，避免存储膨胀 */
    var keys = Object.keys(state.cacheMap);
    if (keys.length > 8) {
      keys.sort(function (a, b) { return (state.cacheMap[b].at || 0) - (state.cacheMap[a].at || 0); });
      keys.slice(8).forEach(function (k) { delete state.cacheMap[k]; });
    }
    await storageSet({ [CACHE_KEY]: state.cacheMap });
  }

  function restoreCacheForCurrentScope() {
    var hit = state.cacheMap[currentCacheKey()];
    if (!hit || !Array.isArray(hit.items) || !sameAnalysisVersion(hit)) return null;
    var map = new Map();
    hit.items.forEach(function (it) { if (it && it.linkId) map.set(String(it.linkId).toLowerCase(), it); });
    return {
      id: hit.id || "", provider: hit.provider || "",
      source: hit.source || "builtin_ai",
      agent: hit.agent || "",
      at: hit.at || 0,
      analysisVersion: hit.analysisVersion || "",
      presetId: hit.presetId || "",
      items: map
    };
  }

  /* ---------------- 样式注入 ---------------- */
  function injectStyles() {
    if ($("ai-module-style")) return;
    var css = `
#aiWrap{overflow:auto;display:block}
#aiWrap.hidden{display:none!important}
#aiWrap .ai-body{overflow:visible}
.ops{margin:10px 20px 16px;padding:14px 16px;border:1px solid var(--border);background:var(--panel);border-radius:12px}
.ops-flex{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:8px 0;font-size:var(--fs-sm)}
.ops-flex small,.ops small{color:var(--text2);font-size:var(--fs-xs)}
.ops-nav{margin:12px 20px 0;float:right}
.ops-scroll{overflow:auto;max-height:49vh;border-radius:8px;border:1px solid var(--border)}
.ops-table{width:100%;table-layout:auto;border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums}
.ops-table th,.ops-table td{position:static;white-space:nowrap;text-align:right;padding:9px 10px;font-size:var(--fs-sm);height:auto;border-bottom:1px solid var(--border)}
.ops-table th{position:sticky;top:0;background:var(--panel2);z-index:1}
.ops-table th:first-child,.ops-table td:first-child,.ops-table td:nth-last-child(2){text-align:left}
.ops-table td:first-child{min-width:200px;max-width:320px;white-space:normal;overflow-wrap:anywhere}
.ops-table small{display:block;margin-top:4px}.ops-table input{float:left;margin:3px 8px 0 0}
.ops-table summary{cursor:pointer;color:var(--accent)}.ops-table .btn{margin-left:4px;padding:5px 8px}
.ops-history{display:grid;gap:5px;margin-top:8px}.ops-history p{margin:0;padding:7px 9px;border-radius:8px;background:var(--panel2);font-size:var(--fs-xs);line-height:1.45}.ops-history small{display:block;margin-top:3px}
.ops-opinions{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(295px,100%),1fr));gap:12px}
.ops-opinions article{min-width:0;overflow-wrap:anywhere}
.rmodal[id^=ops] .mfoot{flex-wrap:wrap}.rmodal[id^=ops] .mbody{min-width:0;overflow-wrap:anywhere}
.rmodal[id^=ops] .fld{min-width:0;flex:1 1 130px}.rmodal[id^=ops] input[type=checkbox]{width:auto}
.ops-flex select{background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:7px}
#opsNames:not([hidden]){display:flex;flex-wrap:wrap;gap:6px;overflow:auto;max-height:clamp(82px,20vh,180px);padding:3px}
#opsNames .btn{max-width:100%;white-space:normal;overflow-wrap:anywhere;text-align:left}
@media(max-width:720px){.ops{margin:8px;padding:8px}.ops-nav{float:none}}
#lossTicker{display:flex;align-items:center;gap:12px;padding:6px 22px;min-width:0;flex:none;background:color-mix(in srgb,var(--neg) 6%,var(--panel));border-bottom:1px solid var(--border)}
#lossTicker button{font:inherit;font-size:var(--fs-sm);color:var(--text);background:transparent;border:0;cursor:pointer;padding:4px 2px}
#lossTicker #lossCount{font-weight:650;color:var(--neg);flex:none}
#lossTicker #lossStory{text-align:left;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lossTicker #lossPause{color:var(--text2);font-size:var(--fs-xs);flex:none}
@media(max-width:600px){#lossTicker{gap:5px;padding:5px 9px}}
.ai-ctrl{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:10px 22px 10px;padding:11px 15px;border:1px solid var(--border);border-radius:16px;background:color-mix(in srgb,var(--panel) 88%,transparent);box-shadow:0 4px 16px rgba(25,35,50,.035);font-size:var(--fs-sm);color:var(--text2);flex-shrink:0}
.ai-ctrl select,.ai-ctrl input[type="text"]{background:var(--panel);border:1px solid var(--border2);border-radius:10px;padding:5px 9px;color:var(--text);font-size:var(--fs-sm);outline:none}
.ai-ctrl select:focus,.ai-ctrl input[type="text"]:focus{border-color:var(--accent)}
.ai-ctrl .sep{width:1px;height:18px;background:var(--border2);margin:0 2px}
.ai-ctrl .spacer{flex:1}
.ai-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--text3);margin-right:5px;vertical-align:1px}
.ai-dot.on{background:var(--pos);box-shadow:0 0 0 3px color-mix(in srgb,var(--pos) 20%,transparent)}
.ai-banners{margin:0 22px;display:flex;flex-direction:column;gap:8px;flex-shrink:0}
.ai-banner{display:flex;align-items:center;gap:10px;padding:9px 14px;border-radius:12px;font-size:var(--fs-sm);border:1px solid var(--border2);background:var(--panel)}
.ai-banner.info{border-color:color-mix(in srgb,var(--accent) 40%,var(--border));background:color-mix(in srgb,var(--accent) 8%,var(--panel))}
.ai-banner.warn{border-color:color-mix(in srgb,var(--amber) 45%,var(--border));background:color-mix(in srgb,var(--amber) 10%,var(--panel))}
.ai-banner .btxt{flex:1;min-width:0;color:var(--text);line-height:1.45}
.ai-buckets{display:flex;gap:8px;flex-wrap:wrap;padding:10px 22px 8px;flex-shrink:0}
.ai-bkt{flex:1 1 128px;min-width:118px;display:flex;flex-direction:column;gap:3px;padding:9px 12px;border:1px solid var(--border);border-radius:13px;background:var(--panel);cursor:pointer;text-align:left;transition:.15s;color:var(--text)}
.ai-bkt:hover{border-color:color-mix(in srgb,var(--accent) 40%,var(--border2));transform:translateY(-1px)}
.ai-bkt.on{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 9%,var(--panel));box-shadow:0 2px 10px rgba(0,122,255,.12)}
.ai-bkt .bk-top{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--text2)}
.ai-bkt .bk-dot{width:8px;height:8px;border-radius:50%;flex:none}
.ai-bkt .bk-n{font-size:var(--fs-lg);font-weight:650;font-variant-numeric:tabular-nums;display:flex;align-items:baseline;justify-content:space-between;gap:6px}
.ai-bkt .bk-p{font-size:var(--fs-xs);font-weight:500;color:var(--text3)}
.ai-bkt .bk-p.pos{color:var(--pos)} .ai-bkt .bk-p.neg{color:var(--neg)}
.ai-c-red{background:var(--neg)} .ai-c-orange{background:#f97316} .ai-c-yellow{background:var(--amber)} .ai-c-blue{background:var(--accent)} .ai-c-green{background:var(--pos)} .ai-c-gray{background:var(--text3)}
.ai-subbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 22px 8px;font-size:var(--fs-xs);color:var(--text3);flex-shrink:0}
.ai-subbar .searchbox{min-width:200px;max-width:280px}
.ai-subbar select{background:var(--panel);border:1px solid var(--border2);border-radius:9px;padding:4px 8px;color:var(--text);font-size:var(--fs-xs)}
.ai-sumnote{margin:0 22px 8px;padding:9px 13px;border-radius:12px;background:var(--panel2);font-size:var(--fs-sm);color:var(--text2);line-height:1.55;flex-shrink:0}
.ai-sumnote b{color:var(--text)}
.ai-body{flex:1;overflow:auto;padding:4px 22px 24px}
.ai-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(350px,100%),1fr));gap:10px}
.ai-card{display:flex;flex-direction:column;gap:9px;padding:13px 15px;border:1px solid var(--border);border-radius:16px;background:var(--panel);box-shadow:0 3px 14px rgba(25,35,50,.035);transition:border-color .15s}
.ai-card:hover{border-color:color-mix(in srgb,var(--accent) 30%,var(--border2))}
.ai-card.cat-stop{border-left:3px solid var(--neg)}
.ai-card.cat-adjust{border-left:3px solid #f97316}
.ai-card.cat-minor{border-left:3px solid var(--amber)}
.ai-card.cat-watch{border-left:3px solid var(--accent)}
.ai-card.cat-scale{border-left:3px solid var(--pos)}
.ai-card.cat-ignore{border-left:3px solid var(--text3)}
.ai-chd{display:flex;gap:10px;align-items:flex-start}
.ai-thumb{width:46px;height:46px;border-radius:10px;object-fit:cover;flex:none;background:var(--thumb-bg);cursor:zoom-in;border:1px solid var(--border)}
.ai-thumb-ph{width:46px;height:46px;border-radius:10px;flex:none;background:var(--thumb-bg);color:var(--thumb-tx);display:flex;align-items:center;justify-content:center;font-size:var(--fs-xs);border:1px solid var(--border)}
.ai-cinfo{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.ai-ctop{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ai-cbadge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:99px;font-size:var(--fs-xs);font-weight:600;color:#fff}
.ai-cbadge.c-red{background:var(--neg)} .ai-cbadge.c-orange{background:#ea580c} .ai-cbadge.c-yellow{background:#c27803} .ai-cbadge.c-blue{background:var(--accent)} .ai-cbadge.c-green{background:var(--pos)} .ai-cbadge.c-gray{background:var(--text3)}
.ai-urg{font-size:var(--fs-xs);color:var(--amber);letter-spacing:1px}
.ai-src-tag{font-size:var(--fs-xs);padding:1px 7px;border-radius:99px;background:var(--panel2);color:var(--text3);margin-left:auto}
.ai-src-tag.fixed{background:color-mix(in srgb,var(--pos) 15%,transparent);color:var(--pos)}
.ai-ctitle{font-size:var(--fs-md);font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ai-cmeta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--text3)}
.ai-flags{display:flex;gap:5px;flex-wrap:wrap}
.ai-flag{padding:1px 7px;border-radius:99px;font-size:var(--fs-xs);border:1px solid var(--border)}
.ai-flag.t-red{color:var(--neg);background:color-mix(in srgb,var(--neg) 9%,transparent);border-color:color-mix(in srgb,var(--neg) 22%,transparent)}
.ai-flag.t-amber{color:var(--amber);background:color-mix(in srgb,var(--amber) 11%,transparent);border-color:color-mix(in srgb,var(--amber) 26%,transparent)}
.ai-flag.t-green{color:var(--pos);background:color-mix(in srgb,var(--pos) 10%,transparent);border-color:color-mix(in srgb,var(--pos) 25%,transparent)}
.ai-flag.t-blue{color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent);border-color:color-mix(in srgb,var(--accent) 24%,transparent)}
.ai-flag.t-gray{color:var(--text2);background:var(--panel2)}
.ai-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;padding:8px 10px;border-radius:11px;background:var(--panel2);font-variant-numeric:tabular-nums}
.ai-kpi{display:flex;flex-direction:column;gap:2px;min-width:0}
.ai-kpi span{font-size:var(--fs-xs);color:var(--text3)}
.ai-kpi b{font-size:var(--fs-sm);color:var(--text);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-kpi b.pos{color:var(--pos)} .ai-kpi b.neg{color:var(--neg)}
.ai-diag{display:flex;flex-direction:column;gap:5px;font-size:var(--fs-sm);line-height:1.55;color:var(--text)}
.ai-diag .row{display:flex;gap:6px}
.ai-diag .k{flex:none;color:var(--text3);font-size:var(--fs-xs);padding-top:2px;min-width:44px}
.ai-diag .v{flex:1;min-width:0}
.ai-diag .act{color:var(--accent);font-weight:500}
.ai-diag .risk{font-size:var(--fs-xs);color:var(--amber)}
.ai-recbar{font-size:var(--fs-xs);color:var(--text3);background:var(--hover2);padding:5px 9px;border-radius:8px;line-height:1.45}
.ai-recbar b{color:var(--amber);font-weight:600}
.ai-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:4px;border-top:1px solid var(--border)}
.ai-acts .btn{padding:4px 10px;font-size:var(--fs-xs)}
.ai-fbbox{padding:10px 11px;border-radius:11px;background:var(--panel2);border:1px solid var(--border2);display:flex;flex-direction:column;gap:7px;font-size:var(--fs-xs)}
.ai-fbbox .fbrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ai-fbbox select,.ai-fbbox input{background:var(--panel);border:1px solid var(--border2);border-radius:8px;padding:4px 8px;color:var(--text);font-size:var(--fs-xs);outline:none}
.ai-fbbox input{flex:1;min-width:160px}
.ai-fbq{padding:2px 8px;border-radius:99px;border:1px solid var(--border2);background:var(--panel);color:var(--text2);cursor:pointer;font-size:var(--fs-xs)}
.ai-fbq:hover{border-color:var(--accent);color:var(--accent)}
.ai-empty{padding:46px 20px;text-align:center;color:var(--text3);font-size:var(--fs-md);line-height:1.8}
.ai-empty b{display:block;font-size:var(--fs-lg);color:var(--text);margin-bottom:6px}
/* 弹窗内部公用排版 */
.aim-sec{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--border);border-radius:12px;background:var(--hover2)}
.aim-sec h4{margin:0;font-size:var(--fs-sm);color:var(--text);display:flex;align-items:center;gap:6px}
.aim-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.aim-grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.aim-chips{display:flex;flex-wrap:wrap;gap:6px}
.aim-item{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--panel);font-size:var(--fs-sm)}
.aim-item .it-main{flex:1;min-width:0;line-height:1.5;color:var(--text)}
.aim-item .it-meta{font-size:var(--fs-xs);color:var(--text3);margin-top:2px}
.aim-tabs{display:flex;gap:4px;margin-bottom:8px;border-bottom:1px solid var(--border);padding-bottom:8px}
.aim-code{width:100%;min-height:120px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--fs-xs);background:var(--panel2);border:1px solid var(--border2);border-radius:10px;padding:8px 10px;color:var(--text);resize:vertical}
.report-toolbar,.report-product-head{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;margin:12px 20px;color:var(--text2);font-size:var(--fs-sm)}
.report-toolbar label{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:100%}.report-toolbar select,.report-product-head input,#aiWebSource{min-width:0;max-width:min(34vw,450px);background:var(--panel);color:var(--text);border:1px solid var(--border2);border-radius:8px;padding:5px 7px;font:inherit}.report-tabs{display:flex;gap:3px;border:1px solid var(--border);border-radius:10px;padding:3px;background:var(--panel2)}.report-tabs .btn{border-radius:7px}.report-check{font-size:var(--fs-xs)}
.report-products{display:grid;align-content:start;gap:8px;min-height:0;overflow:auto;margin:8px 20px 20px}.report-product-row{display:flex;align-items:center;gap:12px;padding:10px 14px;background:var(--panel);border:1px solid var(--border);border-radius:12px}.report-product-row:focus-within,.report-product-row:hover{border-color:var(--border2)}
.report-product{flex:1;min-width:0;display:grid;grid-template-columns:minmax(120px,.8fr) minmax(260px,2fr) minmax(180px,1fr);align-items:center;gap:18px;padding:2px;text-align:left;background:transparent;color:var(--text);border:0;font:inherit;cursor:pointer}.report-product-name{min-width:0;overflow-wrap:anywhere}.report-product-name>b,.report-product-title b{font-size:var(--fs-md)}.report-product small,.report-product-title small{display:block;margin-top:4px;color:var(--text3);font-size:var(--fs-xs)}.report-product-title{display:flex;justify-content:space-between;align-items:center;gap:12px}.report-votes{min-width:0;align-self:start}.report-vote-head{display:block;margin-bottom:4px;color:var(--text3);font-size:var(--fs-xs)}.report-vote-list{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.report-mark{display:inline-flex;align-items:center;gap:5px;max-width:100%;min-width:0;padding:3px 6px;border-radius:7px;background:var(--panel2)}.report-mark-meta{display:grid;min-width:0;line-height:1.2}.report-mark-date,.report-mark-source{display:block;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0;font-size:var(--fs-xs)}.report-mark-date{color:var(--text3)}.report-mark-source{color:var(--text2)}.report-mark .ai-cbadge{flex:none}.report-mark em{font-size:var(--fs-xs);font-style:normal;color:var(--accent)}.report-compare{display:block;margin-top:4px;font-size:var(--fs-xs);color:var(--accent)}.report-product-row>.btn,.report-product-title>.btn{flex:none}
.report-figures{display:grid;gap:5px;min-width:0}.report-period{font-size:var(--fs-xs);line-height:1.45;color:var(--text3);overflow-wrap:anywhere}.report-period b{font-weight:600;color:var(--text2)}.report-recency{display:flex;flex-wrap:wrap;gap:3px 12px;color:var(--text3);font-size:var(--fs-xs);font-variant-numeric:tabular-nums}.report-recency b{font-weight:550;color:var(--text)}.report-recency .neg,.report-daily .neg{color:var(--neg)}.report-recency .pos,.report-daily .pos{color:var(--pos)}.report-figures .ai-kpis{grid-template-columns:repeat(4,minmax(0,1fr))}.report-figures .ai-kpi b{overflow:visible;white-space:normal;overflow-wrap:anywhere}
.report-daily{min-width:0;border-top:1px solid var(--border);padding-top:7px;font-size:var(--fs-sm)}.report-daily summary{cursor:pointer;color:var(--accent);width:fit-content}.report-daily[open]>.report-figures{margin:8px 0}.report-daily table{width:100%;min-width:0;table-layout:auto;border-collapse:collapse;font-size:var(--fs-xs);font-variant-numeric:tabular-nums}.report-daily caption{text-align:left;color:var(--text3);padding:6px 0}.report-daily th,.report-daily td{position:static;min-width:0;padding:4px 6px;border-bottom:1px solid var(--border);text-align:right}.report-daily th:first-child{text-align:left}.report-opinion .report-daily{margin-top:8px}.help-agent:hover{border-color:var(--accent);background:var(--panel2)}
@media(max-width:900px){.report-product{grid-template-columns:minmax(105px,.65fr) minmax(190px,1.5fr);gap:6px 12px}.report-votes{grid-column:1/-1}.report-compare{margin-left:auto}}
@media(max-width:650px){.report-product-row{display:grid;grid-template-columns:minmax(0,1fr);gap:6px}.report-product-row>.btn{justify-self:start}.report-product{grid-template-columns:minmax(0,1fr)}.report-figures .ai-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
.report-toolbar input[type=search],.report-product-head input{width:min(250px,85vw);max-width:100%;padding:6px 9px;font:inherit;border:1px solid var(--border2);border-radius:8px;background:var(--panel);color:var(--text)}.report-opinion>small{display:block;color:var(--text3);margin-top:5px}.report-actions{margin:0 20px;color:var(--text2)}.report-actions>summary{font-size:var(--fs-sm);cursor:pointer}.report-actions .ai-ctrl{margin-left:0;margin-right:0}
.report-opinion{padding:12px;border:1px solid var(--border);background:var(--panel);border-radius:10px}.report-opinion header{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.report-opinion time{margin-left:auto;font-size:var(--fs-xs);color:var(--text3)}.report-facts{display:grid;grid-template-columns:auto 1fr;gap:6px 12px;margin:9px 0 0;font-size:var(--fs-sm);line-height:1.55}.report-facts dt{color:var(--text3)}.report-facts dd{margin:0;overflow-wrap:anywhere}.report-earlier summary{cursor:pointer;margin:8px 0}.report-earlier article+article{margin-top:8px}
.report-card{gap:7px;padding:10px 12px;border-radius:12px}.report-card-head{display:flex;align-items:flex-start;gap:6px;flex-wrap:wrap}.report-card-head>b{flex:1;min-width:140px;font-size:var(--fs-sm);line-height:1.35;overflow-wrap:anywhere}.report-card-head .ai-cbadge{flex:none}.report-card-head>small{color:var(--pos);font-size:var(--fs-xs)}.report-card-meta{color:var(--text3);font-size:var(--fs-xs)}.report-new-tag{padding:1px 6px;border-radius:99px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--accent);font-size:var(--fs-xs);white-space:nowrap}.report-preview{display:flex;align-items:center;gap:4px 14px;flex-wrap:wrap;padding:6px 8px;border-radius:9px;background:var(--panel2);font-size:var(--fs-xs);font-variant-numeric:tabular-nums}.report-preview small{flex-basis:100%;color:var(--text3)}.report-preview span{color:var(--text2)}.report-preview b{font-weight:600;color:var(--text)}.report-preview .neg{color:var(--neg)}.report-preview .pos{color:var(--pos)}.report-opinion-main{display:grid;gap:5px;font-size:var(--fs-sm);line-height:1.45}.report-opinion-main b{font-size:var(--fs-xs);color:var(--text3);font-weight:500}.report-opinion-main p{margin:2px 0 0;overflow-wrap:anywhere}.report-opinion-main>div+div p{color:var(--accent)}.report-evidence{font-size:var(--fs-xs);color:var(--text2)}.report-evidence>summary{cursor:pointer;color:var(--accent)}.report-evidence[open]{padding-top:6px;border-top:1px solid var(--border)}.report-card .report-daily{font-size:var(--fs-xs)}
.help-intro h3{margin:0 0 6px;font-size:var(--fs-xl)}.help-intro p,#boardHelpModal .aim-sec p{margin:0;color:var(--text2);line-height:1.6}.help-steps{margin:0;padding-left:24px;display:grid;gap:8px}.help-steps li::marker{color:var(--accent);font-weight:bold}.help-steps li span{display:block;color:var(--text2);line-height:1.6}.help-agents{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}.help-agent{display:grid;justify-items:center;gap:7px;padding:10px 3px;border-radius:9px;background:var(--panel);color:var(--text);border:1px solid var(--border2);font:inherit;font-weight:600;cursor:pointer}.help-symbol{display:grid;place-items:center;border-radius:8px;width:32px;height:32px;background:#2b3b44;color:white;font-family:ui-monospace,monospace}.symbol-1{background:#176455}.symbol-2{background:#3158a0}.symbol-3{background:#70518a}#helpCopyStatus{font-size:var(--fs-sm);color:var(--accent)}#helpCopyStatus:empty{display:none}#packScopeCheck[hidden]{display:none}
@media(max-width:650px){.report-toolbar,.report-products,.report-product-head{margin-left:10px;margin-right:10px}.report-toolbar select{max-width:60vw}.report-votes{gap:3px}.help-agents{grid-template-columns:repeat(2,minmax(0,1fr))}}
/* ===== 分析任务列表（jb-）：一次分析一张卡片，最新报表展开，其余折叠 ===== */
.jb-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
.jb-tab{border:1px solid var(--border2);background:var(--panel);border-radius:99px;padding:4px 12px;font:inherit;font-size:var(--fs-sm);color:var(--text2);cursor:pointer}
.jb-tab b{color:var(--text);margin-left:4px;font-variant-numeric:tabular-nums}
.jb-tab.on{border-color:var(--accent);background:var(--soft);color:var(--soft-tx,var(--accent))}
.jb-run{flex:none;border:1px solid var(--border);border-radius:14px;overflow:hidden;background:var(--panel);margin-bottom:12px}
.jb-tabs,.jb-empty{flex:none}
/* 弹窗内容区默认是两列网格，高度不够时网格会把每张卡片压扁、不出滚动条；任务列表和连接测试改成普通从上往下排 */
#opsHistory .mbody,#opsProbe .mbody{display:block;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.jb-head{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap;padding:10px 14px;background:var(--panel2);cursor:pointer;list-style:none;user-select:none}
.jb-head::-webkit-details-marker{display:none}
.jb-caret{color:var(--text3);transition:transform .15s;font-size:var(--fs-xs)}
.jb-run[open] .jb-caret{transform:rotate(90deg)}
.jb-title{font-weight:650;color:var(--text);overflow-wrap:anywhere}
.jb-meta{color:var(--text2);font-size:var(--fs-sm)}
.jb-old{font-size:var(--fs-xs);color:var(--text3);padding:1px 7px;border:1px solid var(--border2);border-radius:99px}
.jb-tally{display:flex;gap:4px;flex-wrap:wrap}
.jb-run[open] .jb-tally{display:none}
.jb-acts{margin-left:auto;display:flex;gap:6px}
.jb-job{display:grid;grid-template-columns:minmax(190px,1.3fr) 112px minmax(140px,1fr) 100px minmax(150px,auto);gap:8px 14px;align-items:center;padding:10px 14px;border-top:1px solid var(--border)}
.jb-model{min-width:0}
.jb-model b{font-weight:600;color:var(--text);overflow-wrap:anywhere}
.jb-model small{display:block;color:var(--text3);font-size:var(--fs-xs);margin-top:2px}
.jb-st{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:99px;font-size:var(--fs-xs);font-weight:600;white-space:nowrap;width:fit-content}
.jb-st i{width:6px;height:6px;border-radius:50%;background:currentColor}
.jb-st.run{color:var(--accent);background:var(--soft)}
.jb-st.run i{animation:jbBlink 1s infinite}
@keyframes jbBlink{50%{opacity:.25}}
.jb-st.wait{color:var(--text2);background:var(--panel2)}
.jb-st.ok{color:var(--pos);background:color-mix(in srgb,var(--pos) 12%,transparent)}
.jb-st.part{color:var(--amber);background:color-mix(in srgb,var(--amber) 14%,transparent)}
.jb-st.err{color:var(--neg);background:color-mix(in srgb,var(--neg) 10%,transparent)}
.jb-prog{font-size:var(--fs-xs);color:var(--text3);font-variant-numeric:tabular-nums}
.jb-bar{height:6px;border-radius:99px;background:var(--panel2);overflow:hidden;margin-bottom:4px}
.jb-bar span{display:block;height:100%;border-radius:99px;background:var(--text3)}
.jb-bar span.run{background:var(--accent)}.jb-bar span.ok{background:var(--pos)}.jb-bar span.part{background:var(--amber)}.jb-bar span.err{background:var(--neg)}
.jb-cost{font-size:var(--fs-xs);color:var(--text2);font-variant-numeric:tabular-nums}
.jb-cost small{display:block;color:var(--text3)}
.jb-ops{display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap}
.jb-ops .btn,.jb-acts .btn{padding:4px 10px;font-size:var(--fs-xs)}
.btn.jb-danger{color:var(--neg)}
.jb-why{grid-column:1/-1;font-size:var(--fs-xs);color:var(--neg);background:color-mix(in srgb,var(--neg) 7%,transparent);border-radius:8px;padding:5px 9px;line-height:1.5;overflow-wrap:anywhere}
.jb-why.amber{color:var(--amber);background:color-mix(in srgb,var(--amber) 10%,transparent)}
.jb-log{grid-column:1/-1;font-size:var(--fs-xs);color:var(--text2)}
.jb-log>summary{cursor:pointer;color:var(--text3);width:fit-content}
.jb-log p{margin:4px 0 0;padding:5px 9px;background:var(--panel2);border-radius:8px;line-height:1.6;overflow-wrap:anywhere}
.jb-empty{text-align:center;color:var(--text3);font-size:var(--fs-sm);padding:20px}
/* 服务商与模型：启用/停用拨动开关，绿色为启用，灰色为停用 */
.ops-switch{position:relative;flex:none;width:38px;height:22px;padding:0;border:0;border-radius:99px;background:var(--border2);cursor:pointer;transition:background .18s}
.ops-switch i{position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .18s}
.ops-switch[aria-checked="true"]{background:var(--pos)}
.ops-switch[aria-checked="true"] i{transform:translateX(16px)}
.ops-switch:disabled{opacity:.5;cursor:default}
.ops-mrow.off>span,.ops-mrow.off>.btn[data-ops="edit"]{opacity:.55}
/* 连接测试（pb-） */
.pb-list{border:1px solid var(--border);border-radius:14px;overflow:hidden}
.pb-step{display:grid;grid-template-columns:26px 1fr auto;gap:10px;align-items:start;padding:11px 14px;border-top:1px solid var(--border)}
.pb-step:first-child{border-top:0}
.pb-ico{width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:var(--fs-xs);font-weight:700;background:var(--panel2);color:var(--text3)}
.pb-run .pb-ico{color:var(--accent);background:var(--soft);animation:jbBlink 1s infinite}
.pb-ok .pb-ico{color:#fff;background:var(--pos)}
.pb-warn .pb-ico{color:#fff;background:var(--amber)}
.pb-err .pb-ico{color:#fff;background:var(--neg)}
.pb-main{min-width:0}
.pb-main b{font-weight:600;color:var(--text)}
.pb-main small{display:block;margin-top:3px;font-size:var(--fs-xs);color:var(--text2);line-height:1.55;overflow-wrap:anywhere}
.pb-err .pb-main small{color:var(--neg)}.pb-warn .pb-main small{color:var(--amber)}
.pb-main .jb-log{margin-top:4px}
.pb-run .pb-main small.pb-live{color:var(--accent);font-variant-numeric:tabular-nums}
.pb-ms{font-size:var(--fs-xs);color:var(--text3);font-variant-numeric:tabular-nums;white-space:nowrap}
.pb-advice{margin-top:12px;padding:11px 14px;border-radius:12px;background:var(--soft);color:var(--text);font-size:var(--fs-sm);line-height:1.6}
.pb-advice p{margin:4px 0 0}
.pb-advice.warn{background:color-mix(in srgb,var(--amber) 12%,var(--panel))}
.pb-advice.err{background:color-mix(in srgb,var(--neg) 9%,var(--panel))}
#opsJobs .jb-run{margin:10px 0 0}
@media(max-width:760px){.jb-job{grid-template-columns:1fr 1fr}.jb-model,.jb-ops{grid-column:1/-1}.jb-ops{justify-content:flex-start}}
/* ===== AI 诊断页新版排版（dx-） ===== */
#aiWrap .btn.sm{padding:3px 9px;font-size:var(--fs-xs);border-radius:8px}
.dx-head{display:flex;align-items:center;gap:10px 12px;flex-wrap:wrap;padding:14px 22px 10px}
.dx-head h2{margin:0;font-size:var(--fs-xl);font-weight:650;letter-spacing:-.03em;color:var(--text)}
.dx-meta{color:var(--text2);font-size:var(--fs-sm);display:flex;gap:6px 14px;flex-wrap:wrap;align-items:center;min-width:0}
.dx-meta b{color:var(--text);font-weight:600}
.dx-seg{display:inline-flex;background:var(--panel2);border-radius:10px;padding:3px}
.dx-seg button{border:0;background:none;padding:5px 12px;border-radius:8px;font:inherit;font-size:var(--fs-sm);color:var(--text2);cursor:pointer}
.dx-seg button.on{background:var(--panel);color:var(--text);font-weight:600;box-shadow:0 1px 3px var(--shadow-c,rgba(20,25,35,.12))}
.dx-acts{margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dx-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 4px 3px 10px;border-radius:99px;background:var(--soft);color:var(--soft-tx,var(--accent));font-size:var(--fs-xs)}
.dx-pill.warn{background:color-mix(in srgb,var(--amber) 14%,var(--panel));color:var(--amber)}
.dx-pill button{border:0;background:var(--accent);color:#fff;border-radius:99px;padding:2px 9px;font:inherit;font-size:var(--fs-xs);cursor:pointer}
.dx-pill button.ghost{background:transparent;color:inherit}
.dx-pop{position:relative}
.dx-pop>summary{list-style:none;display:inline-flex;align-items:center;cursor:pointer;user-select:none}.dx-pop>summary::-webkit-details-marker{display:none}
.dx-pop[open]>summary{border-color:var(--accent);color:var(--accent)}
.dx-panel{position:absolute;top:calc(100% + 6px);right:0;z-index:30;min-width:240px;max-width:min(560px,92vw);background:color-mix(in srgb,var(--panel) 96%,transparent);backdrop-filter:blur(14px);border:1px solid var(--border2);border-radius:14px;box-shadow:0 14px 40px var(--shadow-c,rgba(29,35,45,.14));padding:6px}
.dx-panel .grp{font-size:var(--fs-xs);color:var(--text3);padding:7px 10px 3px}
.dx-panel .it{display:flex;align-items:center;gap:6px;width:100%;text-align:left;border:0;background:none;padding:7px 10px;border-radius:8px;color:var(--text);font:inherit;font-size:var(--fs-sm);cursor:pointer}
.dx-panel .it:hover{background:var(--hover2)}
.dx-panel .it small{color:var(--text3);margin-left:auto}
.dx-panel .line{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 10px;font-size:var(--fs-sm);color:var(--text2)}
.dx-panel select{background:var(--panel);color:var(--text);border:1px solid var(--border2);border-radius:8px;padding:4px 7px;font:inherit;font-size:var(--fs-sm);max-width:100%}
.dx-panel .line .btn{padding:3px 9px;font-size:var(--fs-xs)}
.dx-picker{display:flex;flex-direction:column;gap:8px;padding:8px 10px;font-size:var(--fs-sm);color:var(--text2)}
.dx-picker label{display:flex;align-items:center;gap:6px}
.dx-picker select{flex:1;min-width:0;max-width:440px}
.dx-prow{display:flex;gap:6px}
.dx-inline{display:inline-block;font-size:var(--fs-xs);color:var(--text2)}
.dx-inline>summary{cursor:pointer;color:var(--accent)}
.dx-inline[open]{display:block;width:100%;padding:6px 0;line-height:1.6}
.dx-inline p{margin:4px 0}
/* 一行结论 + 收起的 AI 总结 */
.dx-sum{margin:0 22px 8px;display:flex;align-items:center;gap:6px 18px;flex-wrap:wrap;font-size:var(--fs-md);color:var(--text2)}
.dx-sum .say{color:var(--text);font-size:var(--fs-lg)}
.dx-sum .say b{font-weight:650}
.dx-sum .k b{font-weight:650;font-variant-numeric:tabular-nums;color:var(--text)}
.dx-sum b.pos{color:var(--pos)}.dx-sum b.neg{color:var(--neg)}
.dx-sumnote{font-size:var(--fs-xs);color:var(--text3)}
.dx-aisum{margin:0 22px 8px;font-size:var(--fs-sm);color:var(--text2)}
.dx-aisum>summary{cursor:pointer;color:var(--accent);width:fit-content}
.dx-aisum p{margin:6px 0 0;padding:10px 13px;border-radius:12px;background:var(--panel2);line-height:1.7;overflow-wrap:anywhere}
.ai-bkt .bk-dot.all{background:var(--text2)}
/* 卡片：诊断最多 3 行、建议最多 2 行，展开后看全文和依据 */
#aiWrap .ai-card .ai-ctop .ai-src-tag+.ai-src-tag,#aiWrap .ai-card .ai-ctop .report-new-tag+.ai-src-tag{margin-left:0}
#aiWrap .ai-card .ai-ctop .report-new-tag{margin-left:auto}
.ai-card .dx-c3,.ai-card .dx-c2{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.ai-card .dx-c3{-webkit-line-clamp:3}.ai-card .dx-c2{-webkit-line-clamp:2}
.ai-card.open .dx-c3,.ai-card.open .dx-c2{-webkit-line-clamp:unset;display:block}
.ai-card .ai-cmeta .cpy{cursor:pointer;margin-left:3px}
.dx-more{display:none;font-size:var(--fs-xs);color:var(--text2);background:var(--panel2);border-radius:10px;padding:9px 12px;line-height:1.7;overflow-wrap:anywhere}
.ai-card.open .dx-more{display:block}
.dx-more>.ai-diag{margin-bottom:6px}
.dx-more .report-facts{margin:0;font-size:var(--fs-xs)}
.dx-more .report-daily{margin-top:8px;font-size:var(--fs-xs)}
.dx-more .ai-flags{margin-bottom:6px}
.dx-more .ai-recbar{margin-top:6px}
.dx-morebtn{align-self:flex-start;border:0;background:none;padding:0;color:var(--accent);font:inherit;font-size:var(--fs-xs);cursor:pointer}
.ai-card .ai-acts{margin-top:auto}
.ai-card .ai-acts .dx-note{margin-left:auto;font-size:var(--fs-xs);color:var(--text3)}
/* 多份对比表 */
.dx-tbl{margin:0 22px 18px;background:var(--panel);border:1px solid var(--border);border-radius:16px;overflow:hidden}
.dx-crow:hover{background:var(--hover2)}
.dx-crow.st-split{box-shadow:inset 3px 0 0 var(--amber)}
.dx-crow.st-miss{box-shadow:inset 3px 0 0 var(--text3)}
.dx-crow.st-agree{box-shadow:inset 3px 0 0 var(--pos)}
.dx-prod{min-width:0}
.dx-prod .t{font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dx-prod .s{font-size:var(--fs-xs);color:var(--text3);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dx-op .why,.dx-merged .why{color:var(--text);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.dx-op .todo,.dx-merged .todo{margin-top:3px;color:var(--accent);font-weight:550;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dx-ops{display:flex;gap:5px;flex-wrap:wrap}
.dx-fold{display:block;width:100%;text-align:left;border:0;background:none;padding:11px 16px;color:var(--text2);font:inherit;font-size:var(--fs-sm);cursor:pointer}
.dx-fold:hover{color:var(--accent)}
.dx-rpts{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0 22px 12px;font-size:var(--fs-sm);color:var(--text2)}
.dx-rpt{display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border:1px solid var(--border2);border-radius:99px;background:var(--panel)}
.dx-rpt b{color:var(--text);font-weight:600}.dx-rpt small{color:var(--text3)}
.dx-hint{color:var(--text3);font-size:var(--fs-xs);margin-left:4px}
.dx-chead,.dx-crow{display:grid;grid-template-columns:minmax(170px,1fr) repeat(var(--n,2),minmax(180px,1fr)) 104px;gap:14px;padding:12px 16px;align-items:start;border-bottom:1px solid var(--border)}
.dx-chead{padding:8px 16px;font-size:var(--fs-xs);color:var(--text3);background:var(--panel2)}
.dx-chead b{color:var(--text2);font-weight:600}
.dx-crow:last-child{border-bottom:0}
.dx-crow .dx-prod .f{margin-top:6px;font-size:var(--fs-xs);color:var(--text3);font-variant-numeric:tabular-nums}
.dx-crow .dx-prod .f b{font-weight:600;margin:0 8px 0 3px;color:var(--text)}
.dx-crow .dx-prod .f b.pos{color:var(--pos)}.dx-crow .dx-prod .f b.neg{color:var(--neg)}
.dx-op{min-width:0;font-size:var(--fs-sm);line-height:1.5;overflow-wrap:anywhere}
.dx-op .why{margin-top:5px}
.dx-op.odd{background:color-mix(in srgb,var(--amber) 10%,transparent);border-radius:10px;padding:7px 9px;margin:-7px -9px}
.dx-op.none{color:var(--text3);font-size:var(--fs-xs);padding-top:2px}
.dx-merged{grid-column:span var(--n,2);font-size:var(--fs-sm);line-height:1.5;min-width:0;overflow-wrap:anywhere}
.dx-merged .why{margin-top:5px}
.dx-who{font-size:var(--fs-xs);color:var(--pos);margin-left:6px}
.dx-cons{display:inline-block;margin-top:7px;font-size:var(--fs-xs);padding:1px 8px;border-radius:99px}
.dx-cons.split{color:var(--amber);background:color-mix(in srgb,var(--amber) 12%,transparent);font-weight:600}
.dx-cons.miss{color:var(--text2);background:var(--panel2)}
.dx-crow .dx-ops{flex-direction:column;align-items:stretch}
.dx-opstable{margin:6px 22px 24px;color:var(--text2)}
.dx-opstable>summary{cursor:pointer;font-size:var(--fs-sm);padding:8px 2px;color:var(--text2)}
.dx-opstable>summary b{color:var(--text)}
.dx-opstable .ops{margin:6px 0 0}
@media(max-width:900px){
  .dx-chead{display:none}
  .dx-crow{grid-template-columns:1fr}
  .dx-merged{grid-column:auto}
  .dx-op.odd{margin:0}
  .dx-crow .dx-ops{flex-direction:row}
  .dx-acts{margin-left:0}
}
@media(max-width:720px){
  .dx-head{padding:12px 12px 8px}
  .dx-sum,.dx-aisum,.dx-tbl,.dx-rpts,.dx-opstable{margin-left:12px;margin-right:12px}
}
@media(max-width:720px){
  .ai-ctrl,.ai-banners,.ai-sumnote{margin-left:12px;margin-right:12px}
  .ai-buckets,.ai-subbar,.ai-body{padding-left:12px;padding-right:12px}
  .ai-grid{grid-template-columns:1fr}
  .aim-grid2,.aim-grid3{grid-template-columns:1fr}
}
`;
    var st = document.createElement("style");
    st.id = "ai-module-style";
    st.textContent = css;
    document.head.appendChild(st);
  }

  /* ---------------- 重算本地体检数据 ---------------- */
  let digestCache = null;
  function recomputeDigests() {
    if (!board || !core || !state.profile) return;
    var rows = board.getRows() || [];
    var recs = board.getRecords() || [];
    var plans = board.getPlans() || [];
    var preset = activePreset();
    if (rows.length && scopeToRestore) {
      if (scopeToRestore.table === tableFingerprint() && scopeToRestore.presetId === preset.id) {
        state.daysOverride = [0, 7, 14, 30].includes(scopeToRestore.days) ? scopeToRestore.days : null;
        state.shops = new Set(Array.isArray(scopeToRestore.shops) ? scopeToRestore.shops : []);
      }
      scopeToRestore = null;
    }
    var verdictFn = function (r) {
      try { return board.verdict(r, board.effect(r)); } catch (_) { return null; }
    };
    const key = JSON.stringify([state.revision, preset.id, preset.updatedAt, effectiveDays(), [...state.shops].sort(), board.getWinDays()]);
    if (!digestCache || digestCache.rows !== rows || digestCache.key !== key) {
      const out = core.buildLinkDigests(rows, recs, plans, {
        days: effectiveDays(), shops: state.shops, adjustmentDays:board.getWinDays(), preset, verdictFn
      });
      state.scope = out.scope;
      state.digests = out.digests;
      state.digestMap = new Map(out.digests.map(d => [d.linkId.toLowerCase(), d]));
      state.actionStats = core.buildActionStats(recs, verdictFn);
      digestCache = { rows, key };
    }

    /* 若当前结果不是刚加载的外部 Agent，尝试恢复同作用域的 AI 缓存；无缓存则用本地初筛 */
    var cached = restoreCacheForCurrentScope();
    if (libraryReady) {
      const latest = reportView.newestFor(currentCacheKey(),sameAnalysisVersion);
      if (!latest) cached = null;
      else if (!cached || cached.at !== latest.at || (cached.id && cached.id !== latest.id) ||
        (cached.id && (cached.source !== latest.source || cached.agent !== latest.agent || cached.provider !== latest.provider))) cached = reportView.result(latest);
    }
    if (cached && cached.items.size) {
      state.activeResult = cached;
    } else {
      var localMap = new Map();
      var scopeFixes = state.localFixes[currentCacheKey()] || {};
      state.digests.forEach(function (d) {
        var lk = String(d.linkId).toLowerCase();
        if (scopeFixes[lk]) {
          localMap.set(lk, scopeFixes[lk]);
          return;
        }
        localMap.set(lk, {
          linkId: d.linkId,
          category: d.localCategory,
          urgency: d.localUrgency,
          reason: d.localReason,
          action: d.localAction,
          risk: ""
        });
      });
      state.activeResult = {
        source: "local",
        agent: "本地硬标准预体检",
        at: Date.now(),
        presetId: preset.id,
        items: localMap
      };
    }
  }

  function diagForDigest(d) {
    var lk = String(d.linkId).toLowerCase();
    var hit = state.activeResult && state.activeResult.items ? state.activeResult.items.get(lk) : null;
    const r = reviews.get(lk);
    return Object.assign({}, hit, { linkId: d.linkId, category: r?.category || d.localCategory,
      urgency: hit?.urgency || d.localUrgency, reason: hit?._userFixed ? hit.reason : r?.reason || d.localReason,
      action: r?.action || d.localAction, risk: "", _fallbackLocal: !hit });
  }

  let reviews = new Map();
  function observationKey(d) {
    return core.observationKey(d, state.scope, activePreset());
  }
  function reviewRows() {
    reviews = new Map();
    return state.digests.map(d => {
      const id = d.linkId.toLowerCase(), model = state.activeResult?.items.get(id);
      const r = core.reviewLink(d, state.scope, activePreset(), model, state.profile.habits, state.observations[observationKey(d)]);
      reviews.set(id, r);
      return { d, r };
    }).sort((a, b) => a.r.rank - b.r.rank || b.r.urgency - a.r.urgency || a.d.profit3d - b.d.profit3d || a.d.linkId.localeCompare(b.d.linkId));
  }

  let lossEntries = [], lossIndex = 0, lossPaused = matchMedia("(prefers-reduced-motion: reduce)").matches;
  function paintLossStory() {
    const current = lossEntries[lossIndex];
    if (!current) return;
    const {d, r} = current, story = $("lossStory");
    story.dataset.link = d.linkId;
    story.textContent = `${d.shop} · ${d.title}　${r.facts[0]}`;
    story.title = `${story.textContent}　查看趋势与调整记录`;
  }
  function updateLossTicker(entries) {
    const previous = lossEntries[lossIndex]?.d.linkId;
    lossEntries = entries.filter(entry => entry.r.severe);
    lossIndex = Math.max(0, lossEntries.findIndex(entry => entry.d.linkId === previous));
    $("lossTicker").classList.toggle("hidden", !lossEntries.length);
    $("lossCount").textContent = `严重亏损 ${lossEntries.length} 条`;
    $("lossPause").hidden = lossEntries.length < 2;
    $("lossPause").textContent = lossPaused ? "继续轮播" : "暂停轮播";
    $("lossPause").setAttribute("aria-pressed", String(lossPaused));
    paintLossStory();
  }

  function reviewSource(d) {
    const result = state.activeResult, item = result?.items.get(d.linkId.toLowerCase());
    if (item?._userFixed) return "人工纠偏";
    if (!item || result.source === "local") return "本地规则";
    return result.agent || (result.source === "external_agent" ? "本地 Agent" : "内置 AI");
  }
  function reviewTask(d, r) {
    const shop = board.splitShop(d.shop);
    return { linkId: d.code||d.linkId, title: d.title, shop: shop.shop || d.shop, platform: shop.platform || "",
      item: "核查链接表现", before: "", after: "", plan: "", concl: "待观察", gstat: "进行中", reviewBaseline: {...r.baseline, at:Date.now()},
      reason: `${reviewSource(d)} · ${activePreset().name}\n${diagForDigest(d).reason}\n${r.reference}` + (r.habit ? `\n引用的操盘习惯：${r.habit.text}` : ""),
      next: r.action };
  }
  async function addReviewTask(d, r) {
    if (d.pendingPlans.length) return false;
    await board.addPlanDirect(reviewTask(d, r), { src: "ai", reviewTask: true });
    return true;
  }
  function updateTabBadge() {
    var badge = $("aiBadge");
    if (!badge) return;
    var cnt = state.extProposals.length + (pendingDiagnosis() ? 1 : 0);
    badge.textContent = String(cnt);
    badge.style.display = cnt > 0 ? "" : "none";
  }

  /* ---------------- 渲染主视图 ---------------- */
  function renderView() {
    var wrap = $("aiWrap");
    if (!wrap || !state.profile) return;
    recomputeDigests();
    if (libraryReady) reportView.recoverFigures();
    reviewRows();
    workbench.refresh();
    const current=workbench.rows().filter(d=>d.ops.yesterday<0 && -d.ops.yesterday>=activePreset().thresholds.bigLoss1d);
    updateLossTicker(current.map(d=>({d,r:{severe:true,facts:[d.ops.yesterdayDate+' 净亏 '+fmtMoney(d.ops.yesterday)]}})));
    updateTabBadge();
    const reportBtn = $("agentReportBtn");
    const ready = state.activeResult?.source !== "local" || !!reportView.newestFor(currentCacheKey(),sameAnalysisVersion);
    reportBtn.classList.toggle("hidden", !board.getRows().length);
    reportBtn.disabled = false;
    reportBtn.textContent = ready ? "经营巡检 / 查看报告" : "经营巡检";
    reportBtn.title = "查看经营巡检、模型任务和历史报告";
    if (board.getView() !== "ai") return;

    var preset = activePreset();
    var days = effectiveDays();
    var res = state.activeResult || { source: "local", items: new Map() };
    var hasRows = (board.getRows() || []).length > 0;
    const history = reportView.layout(currentCacheKey());
    const isLive = history.content === null;
    const liveDigests = isLive ? state.digests : [];
    const ui = reportView.ui;
    const catKey = function (k) { return core.CAT_MAP[k] ? k : "watch"; };

    /* 统计各类数量（不受分类筛选影响） */
    var counts = {};
    liveDigests.forEach(function (d) { var k = catKey(diagForDigest(d).category); counts[k] = (counts[k] || 0) + 1; });

    /* 按分类与搜索词筛选；每类内先看紧急度，再看亏损多少 */
    var kw = (state.keyword || "").trim().toLowerCase();
    var visible = liveDigests.filter(function (d) {
      var dg = diagForDigest(d);
      if (state.bucket !== "all" && catKey(dg.category) !== state.bucket) return false;
      if (kw) {
        var hay = [d.linkId, d.code, d.title, d.shop, dg.reason, dg.action, dg.risk].join(" ").toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      return true;
    });

    var presetOpts = state.profile.presets.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === preset.id ? " selected" : "") + ">" + esc(p.name) + "</option>";
    }).join("");

    var dayBtns = [[7, "近7天"], [14, "近14天"], [30, "近30天"], [0, "全部"]].map(function (pair) {
      return '<button type="button" class="btn sm' + (days === pair[0] ? " primary" : " ghost") + '" data-ai-days="' + pair[0] + '">' + pair[1] + "</button>";
    }).join("");

    /* 顶部右侧的提醒小条：取代原来的大横幅 */
    var pills = "";
    if (state.bridgeOnline && state.bridgeHealth?.app === "adledger-bridge" && !state.bridgeHealth.reportHistory) {
      pills += '<span class="dx-pill warn" title="本机连接程序需要升级才能分别保存各 Agent 的报告。在「使用说明」复制所用 Agent 的设置说明，发给它即可检查并升级。">本机连接程序需要升级</span>';
    } else if (state.bridgeOnline && state.bridgeHealth?.reportHistory && !state.bridgeHealth.reportFigures) {
      pills += '<span class="dx-pill warn" title="升级本机连接程序后，关掉看板时生成的 Agent 报告也会保存逐日经营数据。可在「使用说明」复制设置说明交给 Agent 升级。">建议升级本机连接程序</span>';
    }
    if (pendingDiagnosis()) {
      pills += '<span class="dx-pill" title="' + esc(state.extDiagnosis.items.length + " 个链接 · " + fmtTime(state.extDiagnosis.at)) + '">收到 ' + esc(state.extDiagnosis.agent || "本地 Agent") + ' 的新报告' +
        '<button type="button" data-ai-act="loadExtDiag">切换查看</button><button type="button" class="ghost" data-ai-act="dismissExtDiag">忽略</button></span>';
    }
    if (state.extProposals.length) {
      pills += '<span class="dx-pill warn" title="规则/操盘习惯优化或待办计划提议，确认后才生效">' + state.extProposals.length + ' 份待审核建议<button type="button" data-ai-act="openProposals">审核</button></span>';
    }

    /* 顶部说明：这是哪份数据、谁判的 */
    const missing = isLive && res.source === "builtin_ai" ? state.digests.filter(d => !res.items.has(d.linkId.toLowerCase())) : [];
    var metaHtml = history.meta;
    if (isLive) {
      var sc = state.scope || {};
      var who = res.source === "builtin_ai" ? ("接口 AI · " + (res.agent || (state.aiCfg && state.aiCfg.model) || ""))
        : res.source === "external_agent" ? (res.agent || "本地 Agent")
        : res.source === "web_ai" ? ("网页版 · " + (res.agent || "")) : "";
      var covered = res.source === "local" ? state.digests.length : state.digests.filter(d => res.items.has(d.linkId.toLowerCase())).length;
      metaHtml = !hasRows ? "<span>还没有导入利润数据</span>" : !sc.latestDate ? "<span>暂无可用利润数据</span>" :
        '<span>报表截至 <b>' + esc(String(sc.toDate || "").slice(5) || "—") + '</b> · 近 ' + esc(sc.windowDays) + ' 天 · ' + (state.shops.size ? state.shops.size + " 家店铺" : "全部店铺") + "</span>" +
        (who ? '<span>判断来源 <b>' + esc(who) + "</b> · " + esc(fmtTime(res.at)) + "</span>" : "<span>判断来源 <b>本地规则初筛</b></span>") +
        "<span>已判断 <b>" + covered + "</b> / " + state.digests.length + " 个链接" + (sc.skippedCount ? "（另有 " + sc.skippedCount + " 个未达门槛）" : "") + "</span>" +
        (missing.length ? '<details class="dx-inline"><summary>待分析 ' + missing.length + " 个</summary>" + esc(missing.map(d => d.linkId).join("、")) + "</details>" +
          (state.running ? "" : '<button type="button" class="btn sm" data-ai-act="resumeAi">继续分析遗漏的 ' + missing.length + " 个</button>") : "");
    } else if (history.view === "source") {
      metaHtml += '<button type="button" class="btn sm ghost" data-ai-act="live">回到当前结果</button>';
    }

    /* 右上角：历史报告 / 重新分析 / 工具菜单 */
    var unresFb = (state.profile.feedback || []).filter(function (f) { return !f.resolved; }).length;
    var runBtn = !hasRows ? "" : state.running
      ? '<button type="button" class="btn danger" data-ai-act="cancelAi">⏹ 取消分析</button>'
      : '<button type="button" class="btn primary" data-ai-act="runAi">' + (res.source === "local" ? "开始分析" : "重新分析") + "</button>";
    var pickHtml = '<details class="dx-pop" id="dxPick" data-keep><summary class="btn">' + (history.view === "product" ? "对比范围 ▾" : "历史报告 ▾") + '</summary><div class="dx-panel">' + history.picker + "</div></details>";
    var toolsHtml = '<details class="dx-pop" id="dxTools" data-keep><summary class="btn">⋯ 工具</summary><div class="dx-panel">' +
      '<div class="grp">分析设置</div>' +
      '<div class="line">分析方案 <select id="aiPresetSel">' + presetOpts + '</select><button type="button" class="btn ghost" data-ai-act="editPreset" data-dx-close title="调整亏损阈值、稳定成交标准与自定义规则">编辑</button></div>' +
      '<div class="line">时间 ' + dayBtns + "</div>" +
      '<div class="line">店铺 <button type="button" class="btn sm" id="aiShopBtn">' + (state.shops.size ? ("🏪 " + state.shops.size + " 家店铺") : "🏪 全部店铺") + "</button></div>" +
      '<button type="button" class="it" data-ops="models" data-dx-close>模型管理</button>' +
      '<div class="grp">数据与记录</div>' +
      (hasRows ? '<button type="button" class="it" data-ai-act="opsTable" data-dx-close>经营巡检底表<small>原来那张大表</small></button>' : "") +
      '<button type="button" class="it" data-ops="jobs" data-dx-close>分析任务记录</button>' +
      '<button type="button" class="it" data-ai-act="openProfile" data-dx-close title="查看与优化个人操盘习惯本、纠偏日志与实战画像">习惯档案' + (unresFb ? ("<small>" + unresFb + " 条纠偏待整理</small>") : "") + "</button>" +
      '<div class="grp">其他接入</div>' +
      '<button type="button" class="it" data-ai-act="copyPack" data-dx-close title="不填 Key 也能用：复制打包好的数据与规则给网页版 AI，并支持粘贴结果回填">复制分析包<small>网页版 AI</small></button>' +
      '<button type="button" class="it" data-ai-act="openBridge" data-dx-close title="连接本机 Agent 并接收分析报告"><span class="ai-dot' + (state.bridgeOnline ? " on" : "") + '"></span>本地接口</button>' +
      '<button type="button" class="it" data-ai-act="openAiCfg" data-dx-close title="用于旧报告续跑与习惯提炼">旧版接口</button>' +
      "</div></details>";
    var headHtml = '<div class="dx-head"><h2>AI 诊断</h2>' +
      '<div class="dx-seg" role="group" aria-label="诊断视角">' + [["source", "单份报告"], ["product", "多份对比"]].map(function (p) {
        return '<button type="button" data-report-view="' + p[0] + '" aria-pressed="' + (history.view === p[0]) + '"' + (history.view === p[0] ? ' class="on"' : "") + ">" + p[1] + "</button>";
      }).join("") + "</div>" +
      '<div class="dx-meta">' + (metaHtml || "") + "</div>" +
      '<div class="dx-acts">' + pills + pickHtml + runBtn + toolsHtml + "</div></div>";

    /* 主体：总结论 → 分类条 → 按类分组的判断 */
    var bodyHtml = "";
    if (!isLive) {
      bodyHtml = history.content;
    } else if (!hasRows) {
      bodyHtml = '<div class="ai-empty"><b>还没有导入利润数据</b>请先点击右上角「📂 导入表格」或「⚡ 一键抓取」加载聚水潭利润报表，AI 诊断会自动按你的标准算好每个链接的盈亏与稳定度。</div>';
    } else if (!state.digests.length) {
      bodyHtml = '<div class="ai-empty"><b>当前筛选条件下没有符合门槛的链接</b>可以在右上角「⋯ 工具」里切大时间范围、清空店铺筛选，或编辑方案打开「包含无推广费链接」、调低门槛。</div>';
    } else {
      var toDate = state.scope.toDate;
      var entries = state.digests.map(function (d) { return { cat: catKey(diagForDigest(d).category), y: d.lastDataDate === toDate ? d.profit1d : null, profit: d.totalProfit }; });
      var nums = ui.moneyNums(entries, state.scope.windowDays).concat([["严重亏损", lossEntries.length + " 条", lossEntries.length ? "neg" : ""]]);
      var note = res.source === "local" ? "本地规则初筛，还没让 AI 判断，点右上角「开始分析」" : "";
      bodyHtml = ui.verdict(counts, nums, note) +
        ui.catBuckets(entries, "ai-bkt", state.bucket === "all" ? "" : state.bucket) +
        ui.searchBar("aiSearch", state.keyword, "搜索链接ID / 标题 / 店铺 / 原因…", "默认按紧急程度排序 · 长文字点「展开全文」看") +
        ui.grid(visible.map(function (d) { var dg = diagForDigest(d); return { cat: catKey(dg.category), urgency: dg.urgency, profit: d.totalProfit, html: liveCard(d) }; }),
          "当前分类或搜索词下没有链接，点「全部」或清空搜索框看看。");
    }

    /* 原来的经营巡检大表收到最底部，默认折叠 */
    var opsHtml = hasRows ? '<details class="dx-opstable" id="dxOpsTable" data-keep><summary><b>经营巡检数据底表</b> · 每个链接的昨日 / 3 / 7 / 14 / 30 天净利，可勾选后选择模型分析</summary>' + workbench.html() + "</details>" : "";

    var keepOpen = Array.from(wrap.querySelectorAll("details[data-keep][open]")).map(function (el) { return el.id; });
    const scroll=wrap.scrollTop;
    wrap.innerHTML = headHtml + bodyHtml + opsHtml;
    keepOpen.forEach(function (id) { var el = $(id); if (el) el.open = true; });
    wrap.scrollTop=scroll;
  }
  /* 当前结果里的一个链接：原「最近诊断」卡片，长文字和依据收在「展开全文」里 */
  function liveCard(d) {
    var dg = diagForDigest(d);
    var ui = reportView.ui;
    var flagsHtml = (d.hitFlags || []).slice(0, 6).map(function (fk) {
      var m = core.FLAG_META[fk];
      if (!m) return "";
      var txt = m.label;
      if (fk === "consec_loss") txt = "连亏" + d.consecLossDays + "天";
      else if (fk === "big_loss_7d") txt = "7日亏¥" + Math.round(-d.profit7d);
      else if (fk === "big_loss_3d") txt = "3日亏¥" + Math.round(-d.profit3d);
      else if (fk === "big_loss_1d") txt = "末日亏¥" + Math.round(-d.profit1d);
      return '<span class="ai-flag t-' + m.tone + '">' + esc(txt) + "</span>";
    }).join("");

    var prTxt = d.profitRate == null ? "—" : (d.profitRate.toFixed(1) + "%");
    var stableTxt = d.activeDays + "/" + d.windowDays + " 天有成交 · 单日成交峰值占 " + Math.round(d.top1DayShare * 100) + "%";
    var recentRecHtml = "";
    if (d.recentRecs && d.recentRecs.length) {
      var r0 = d.recentRecs[0];
      recentRecHtml = '<div class="ai-recbar"><b>最近调整</b>（' + esc(r0.date) + " · " + r0.daysAgo + "天前）：" +
        esc(r0.item || r0.plan || "调整") + (r0.before || r0.after ? (" " + esc(r0.before || "—") + "→" + esc(r0.after || "—")) : "") +
        (r0.verdict ? (" · [" + esc(r0.verdict) + "]") : "") +
        (d.pendingPlans && d.pendingPlans.length ? (" · 另有 " + d.pendingPlans.length + " 个待办计划") : "") + "</div>";
    } else if (d.pendingPlans && d.pendingPlans.length) {
      recentRecHtml = '<div class="ai-recbar"><b>待办计划：</b>已有 ' + d.pendingPlans.length + " 个未执行计划（" + esc(d.pendingPlans[0].item) + "）</div>";
    }

    var isLocal = !state.activeResult || state.activeResult.source === "local";
    var tags = (dg._userFixed ? '<span class="ai-src-tag fixed">✓ 已人工纠偏</span>' : (!isLocal && dg._fallbackLocal ? '<span class="ai-src-tag">本地初筛</span>' : "")) +
      (d.pendingPlans && d.pendingPlans.length ? '<span class="ai-src-tag">已有待办</span>' : "");

    var fbHtml = "";
    if (state.editingFeedbackLink === d.linkId) {
      var catOpts = core.CATEGORIES.map(function (c) {
        return '<option value="' + c.key + '"' + (c.key === dg.category ? " selected" : "") + ">" + esc(c.label) + "</option>";
      }).join("");
      fbHtml =
        '<div class="ai-fbbox" data-fb-link="' + esc(d.linkId) + '">' +
          '<div class="fbrow"><span>应该归类为：</span><select class="ai-fb-cat">' + catOpts + "</select></div>" +
          '<div class="fbrow">' + QUICK_CORRECTIONS.map(function (t) { return '<button type="button" class="ai-fbq" data-fb-quick="' + esc(t) + '">' + esc(t) + "</button>"; }).join("") + "</div>" +
          '<div class="fbrow"><input type="text" class="ai-fb-note" placeholder="顺手写半句原因（会沉淀给 AI 和本地 Agent 学习你的习惯）">' +
            '<button type="button" class="btn primary" data-ai-act="saveFb" data-link="' + esc(d.linkId) + '">保存纠偏</button>' +
            '<button type="button" class="btn ghost" data-ai-act="closeFb">取消</button></div>' +
        "</div>";
    }

    var sign = function (n) { return n == null || !isFinite(n) || n === 0 ? "" : n < 0 ? "neg" : "pos"; };
    var y = d.lastDataDate === state.scope.toDate ? d.profit1d : null;
    var more = (flagsHtml ? ('<div class="ai-flags">' + flagsHtml + "</div>") : "") +
      "<div>区间成交 " + esc(fmtMoney(d.totalAmount)) + " · 推广费 " + esc(fmtMoney(d.totalAd)) +
        " · 1/3/7 日盈亏 " + esc(fmtMoney(y)) + " / " + esc(fmtMoney(d.covers3d ? d.profit3d : null)) + " / " + esc(fmtMoney(d.covers7d ? d.profit7d : null)) +
        " · " + esc(stableTxt) + " · 紧急程度 " + esc(dg.urgency || 2) + "/5</div>" +
      recentRecHtml;
    var actions =
      '<button type="button" class="btn" data-ai-act="openDrawer" data-link="' + esc(d.linkId) + '">明细</button>' +
      '<button type="button" class="btn primary" data-ai-act="toPlan" data-link="' + esc(d.linkId) + '">' + (d.pendingPlans.length ? "查看待办" : "加待办") + "</button>" +
      '<button type="button" class="btn ghost" data-ai-act="toggleFb" data-link="' + esc(d.linkId) + '">判得不对</button>';
    return ui.card({
      key: "live|" + d.linkId,
      cat: core.CAT_MAP[dg.category] ? dg.category : "watch",
      thumb: ui.thumb(d.code, d.shop),
      title: d.title || d.linkId,
      sub: '<span>ID ' + esc(d.code) + '<span class="cpy" data-cpy="' + esc(d.code) + '" title="复制链接ID">⧉</span></span><span>🏪 ' + esc(d.shop || "—") + "</span>",
      tags: tags,
      why: dg.reason || d.localReason,
      todo: dg.action || d.localAction,
      risk: dg.risk,
      kpis: ui.kpis([["近1日", fmtMoney(y), sign(y)], ["近" + d.windowDays + "天", fmtMoney(d.totalProfit), sign(d.totalProfit)],
        ["利润率", prTxt], ["投产", d.roi == null ? "—" : d.roi.toFixed(2)]]),
      more: more,
      actions: actions,
      extra: fbHtml,
      note: "紧急度 " + (dg.urgency || 2) + "/5"
    });
  }

  /* ---------------- 核心动作：运行内置 AI 批量分析 ---------------- */
  async function runBuiltinAi(resume, reportKey) {
    if (state.running) return;
    if (!state.digests.length) { toast("当前没有可分析的链接", "warn"); return; }
    const inputKey=currentCacheKey(), inputRevision=state.revision;
    var cfgR = await send("ai:getCfg");
    if (cfgR && cfgR.ok) state.aiCfg = cfgR.cfg;
    var cfg = state.aiCfg || {};
    if (!configuredAi(cfg)) {
      toast("请先完成「AI 设置」（填写接口地址、模型名和 API Key）", "warn");
      openAiCfgModal();
      return;
    }
    var permOk = await ensureHostPermission(cfg.baseUrl);
    if (!permOk) { toast("未授予访问该 AI 接口域名的权限", "err"); return; }
    if (state.running || inputKey!==currentCacheKey() || inputRevision!==state.revision) return;
    const savedReport=reportKey && reportView.catalog.get(reportKey);
    if(reportKey && (!savedReport || savedReport.scopeKey!==inputKey || !sameAnalysisVersion(savedReport))) return;
    const prior = savedReport ? reportView.result(savedReport) : resume ? state.activeResult : null;
    if(resume&&!prior) return;
    if (prior && (prior.source !== "builtin_ai" || prior.agent !== cfg.model || (prior.provider && prior.provider !== cfg.provider))) {
      toast("模型或诊断来源已改变，请重新开始分析", "warn"); return;
    }
    const allItems = new Map(prior?.items || []);
    const requested = state.digests.filter(d=>!allItems.has(d.linkId.toLowerCase()));
    if (!requested.length) return;

    var token = ++state.runToken;
    var stale = function () { return token !== state.runToken || inputRevision !== state.revision || inputKey !== currentCacheKey(); };
    var runId = "ai_" + Date.now();
    state.running = true;
    state.runId = runId;
    renderView();

    var preset = activePreset();
    var batchSize = Math.max(5, Math.min(35, Number(cfg.batchSize) || 15));
    var batches = [];
    for (var i = 0; i < requested.length; i += batchSize) {
      batches.push(requested.slice(i, i + batchSize));
    }

    board.progress.start("AI 正在分析 0/" + batches.length + " 批…");
    var doneBatches = 0;
    var failedBatches = 0;
    var lastErr = "";

    try {
      /* 每次最多 2 批并发，兼顾速度与接口限流 */
      for (var b = 0; b < batches.length; b += 2) {
        if (stale()) return;
        var slice = batches.slice(b, b + 2);
        var tasks = slice.map(function (chunk) {
          var req = core.buildBatchPrompt(chunk, {
            preset: preset,
            habits: state.profile.habits,
            feedback: state.profile.feedback,
            actionStats: state.actionStats,
            scope: state.scope,
            maskShop: !!cfg.maskShop
          });
          return send("ai:chat", {
            runId: runId,
            messages: req.messages,
            jsonMode: true
          }).then(function (resp) {
            if (stale()) return;
            if (!resp || !resp.ok) throw new Error((resp && resp.msg) || "AI 调用失败");
            var parsed = core.extractJson(resp.content);
            var norm = core.normalizeDiagnosisItems(parsed);
            norm.items.forEach(function (it) {
              const id = it.linkId.toLowerCase();
              if (chunk.some(d => d.linkId.toLowerCase() === id)) allItems.set(id, it);
            });
          }).catch(function (e) {
            if (stale()) return;
            failedBatches++;
            lastErr = String((e && e.message) || e);
          }).finally(function () {
            if (stale()) return;
            doneBatches++;
            board.progress.update({
              done: doneBatches,
              total: batches.length,
              text: "AI 正在分析 第 " + doneBatches + "/" + batches.length + " 批 · 已诊断 " + allItems.size + "/" + state.digests.length + " 个链接"
            });
          });
        });
        await Promise.all(tasks);
      }

      if (stale()) return;
      if (allItems.size === (prior?.items.size || 0)) {
        throw new Error((lastErr || "模型未返回有效链接")+`，仍缺 ${requested.length} 个：${requested.map(d=>d.linkId).join("、")}`);
      }

      state.activeResult = {
        source: "builtin_ai",
        provider: cfg.provider || "custom",
        agent: cfg.model || "AI",
        at: Date.now(),
        presetId: preset.id,
        items: allItems
      };
      await saveResultToCache(state.activeResult);
      if (stale()) return;
      if(savedReport) reportView.live();
      const missing=state.digests.filter(d=>!allItems.has(d.linkId.toLowerCase()));
      toast(missing.length ? `已诊断 ${allItems.size} / ${state.digests.length}，缺 ${missing.length} 个链接`+(failedBatches?`（${failedBatches} 批失败）`:"") : `AI 诊断完成，共分析 ${allItems.size} 个链接`,{kind:missing.length?"warn":"ok"});
    } catch (e) {
      if (stale()) return;
      toast("AI 分析失败：" + ((e && e.message) || e), "err");
    } finally {
      if (token === state.runToken) {
        state.running = false;
        state.runId = "";
        board.progress.end();
        renderView();
      }
    }
  }

  function cancelBuiltinAi() {
    if (!state.running) return;
    var rid = state.runId;
    state.runToken++;
    state.running = false;
    state.runId = "";
    send("ai:abort", { runId: rid });
    board.progress.end();
    toast("已取消 AI 分析", "warn");
    renderView();
  }

  /* ---------------- 卡片纠偏与无感采纳学习 ---------------- */
  async function saveCardFeedback(linkId, box) {
    var d = state.digestMap.get(String(linkId).toLowerCase());
    if (!d || !box) return;
    var dg = diagForDigest(d);
    var newCat = box.querySelector(".ai-fb-cat").value;
    var note = (box.querySelector(".ai-fb-note").value || "").trim();
    if (!note && newCat === dg.category) {
      toast("请选择你认为正确的分类，或写一句修正原因", "warn");
      return;
    }
    var oldCat = dg.category;
    /* 记录到反馈日志（供 AI / Codex 复盘沉淀到个人习惯本） */
    var entry = {
      id: "fb_" + Date.now() + "_" + Math.random().toString(36).slice(2, 5),
      at: Date.now(),
      type: "correction", productKey:d.productKey,reportId:state.activeResult?.id,
      linkId: d.linkId,
      title: d.title,
      shop: d.shop,
      aiCategory: (core.CAT_MAP[oldCat] || { label: oldCat }).label,
      aiCategoryKey: oldCat,
      userCategory: (core.CAT_MAP[newCat] || { label: newCat }).label,
      userCategoryKey: newCat,
      aiReason: dg.reason || d.localReason || "",
      userNote: note,
      resolved: false
    };
    state.profile.feedback = [entry].concat(state.profile.feedback || []).slice(0, 100);
    await saveProfile(true);

    /* 原地修正卡片分类 */
    if (!state.activeResult) {
      state.activeResult = { source: "local", agent: "本地初筛", at: Date.now(), presetId: activePreset().id, items: new Map() };
    }
    var updated = Object.assign({}, dg, {
      linkId: d.linkId,
      category: newCat,
      reason: note ? ("【人工纠偏】" + note + (dg.reason ? "（原判：" + dg.reason + "）" : "")) : dg.reason,
      _userFixed: true
    });
    var lk = String(d.linkId).toLowerCase();
    state.activeResult.items.set(lk, updated);
    if (state.activeResult.source === "local") {
      var ckey = currentCacheKey();
      if (!state.localFixes[ckey]) state.localFixes[ckey] = {};
      state.localFixes[ckey][lk] = updated;
    } else {
      await saveResultToCache(state.activeResult, true);
    }

    state.editingFeedbackLink = "";
    renderView();
    toast("已记录纠偏并更新分类，后续可在「🧠 习惯档案」或本地 Agent 中总结进规则", "ok");
  }

  function openPlanFromCard(linkId) {
    var d = state.digestMap.get(String(linkId).toLowerCase());
    if (!d) return;
    var dg = diagForDigest(d);
    if (d.pendingPlans.length) { board.openPlans(); return; }
    var pre = Object.assign(reviewTask(d, reviews.get(d.linkId.toLowerCase())), {reviewTask:true});
    /* 记下建议快照：等用户保存计划后自动对比是否改过方案，实现无感学习 */
    state.pendingPlanTrack = {
      linkId: d.code, productKey:d.productKey,
      title: d.title,
      shop: d.shop,
      aiCategory: dg.category,
      suggestedItem: pre.item,
      suggestedBefore: pre.before,
      suggestedAfter: pre.after,
      suggestedAction: dg.action || "",
      at: Date.now()
    };
    board.openNewPlan(pre);
  }

  async function onBoardPlanAdded(plan) {
    var tr = state.pendingPlanTrack;
    if (!tr || !plan?.reviewTask) return;
    if (Date.now() - tr.at > 10 * 60 * 1000) { state.pendingPlanTrack = null; return; }
    if (String(plan.linkId || "").trim().toLowerCase() !== String(tr.linkId || "").trim().toLowerCase()) return;
    state.pendingPlanTrack = null;

    var aiStr = [tr.suggestedItem, (tr.suggestedBefore || tr.suggestedAfter) ? (tr.suggestedBefore + "→" + tr.suggestedAfter) : ""].filter(Boolean).join(" ").trim() || tr.suggestedAction;
    var actStr = [plan.item || plan.plan, (plan.before || plan.after) ? ((plan.before || "—") + "→" + (plan.after || "—")) : ""].filter(Boolean).join(" ").trim();
    if (aiStr && actStr && aiStr !== actStr) {
      var entry = {
        id: "fb_" + Date.now() + "_" + Math.random().toString(36).slice(2, 5),
        at: Date.now(),
        type: "plan_diff",
        linkId: tr.linkId, productKey:tr.productKey,
        title: tr.title,
        shop: tr.shop,
        aiSuggestion: aiStr,
        userActual: actStr,
        userNote: plan.reason || "",
        resolved: false
      };
      state.profile.feedback = [entry].concat(state.profile.feedback || []).slice(0, 100);
      await saveProfile(true);
      if (board.getView() === "ai") renderView();
    }
  }

  /* ---------------- 弹窗管理通用壳 ---------------- */
  function ensureModal(id, title, widthPx) {
    var m = $(id);
    if (m) return m;
    m = document.createElement("div");
    m.className = "rmodal";
    m.id = id;
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.innerHTML =
      '<div class="mbox" style="width:' + (widthPx || 680) + 'px">' +
        '<div class="mhead"><b class="aim-title">' + esc(title) + '</b><button type="button" class="mclose" data-aim-close="1" aria-label="关闭">✕</button></div>' +
        '<div class="mbody" style="grid-template-columns:1fr;gap:12px"></div>' +
        '<div class="mfoot"></div>' +
      "</div>";
    document.body.appendChild(m);
    m.addEventListener("click", function (e) {
      if (e.target === m || e.target.closest("[data-aim-close]")) m.classList.remove("show");
    });
    return m;
  }

  /* ---------------- 弹窗 1：AI 接口设置 ---------------- */
  async function openAiCfgModal() {
    var r = await send("ai:getCfg");
    if (r && r.ok) state.aiCfg = r.cfg;
    var c = state.aiCfg || {};
    var m = ensureModal("aiCfgModal", "⚙ AI 接口设置（OpenAI 兼容协议）", 620);
    var body = m.querySelector(".mbody");
    var foot = m.querySelector(".mfoot");

    var provChips = PROVIDERS.map(function (p) {
      return '<button type="button" class="btn ghost' + (c.provider === p.id ? " on" : "") + '" data-prov="' + p.id + '" style="padding:4px 9px;font-size:var(--fs-xs)">' + esc(p.name) + "</button>";
    }).join("");

    body.innerHTML =
      '<div class="aim-sec"><h4>快捷填入常见模型厂商</h4><div class="aim-chips" id="aiProvChips">' + provChips + "</div></div>" +
      '<div class="fld"><label>接口地址（Base URL）<i>*</i></label><input type="text" id="aiBaseUrl" value="' + esc(c.baseUrl || "") + '" placeholder="https://api.deepseek.com/v1"></div>' +
      '<div class="aim-grid2">' +
        '<div class="fld"><label>模型名称（Model）<i>*</i></label><input type="text" id="aiModel" value="' + esc(c.model || "") + '" placeholder="如 deepseek-chat / qwen-plus"></div>' +
        '<div class="fld"><label>API Key（仅存本机，不进云同步）</label><input type="password" id="aiKey" value="" placeholder="' + (c.hasKey ? ("已保存 " + esc(c.keyPreview) + "（留空不改）") : "粘贴你的 API Key") + '" autocomplete="off"></div>' +
      "</div>" +
      '<div class="aim-grid3">' +
        '<div class="fld"><label>每批分析链接数</label><input type="number" id="aiBatch" min="5" max="35" value="' + (c.batchSize || 15) + '"></div>' +
        '<div class="fld"><label>温度（越低越稳定）</label><input type="number" id="aiTemp" min="0" max="1" step="0.1" value="' + (c.temperature != null ? c.temperature : 0.2) + '"></div>' +
        '<div class="fld"><label>单批超时（秒）</label><input type="number" id="aiTimeout" min="20" max="300" value="' + (c.timeoutSec || 90) + '"></div>' +
      "</div>" +
      '<label style="display:flex;align-items:center;gap:8px;font-size:var(--fs-sm);color:var(--text2);cursor:pointer"><input type="checkbox" id="aiMaskShop"' + (c.maskShop ? " checked" : "") + '> 发送给云端 AI 时隐藏真实店铺名（自动脱敏为「店铺#1 / 店铺#2」）</label>' +
      '<div style="font-size:var(--fs-xs);color:var(--text3);line-height:1.6">说明：支持所有兼容 OpenAI 接口的模型与中转站，也支持本机 Ollama。API Key 只存在本机扩展存储，<b>绝不上传坚果云，也不暴露给本地 Agent 接口</b>。</div>';

    foot.innerHTML =
      '<span class="mhint" id="aiCfgMsg"></span>' +
      '<button type="button" class="btn" id="aiCfgTest">测试连接</button>' +
      '<button type="button" class="btn" data-aim-close="1">取消</button>' +
      '<button type="button" class="btn primary" id="aiCfgSave">保存设置</button>';

    var selectedProv = c.provider || "deepseek";
    body.querySelector("#aiProvChips").addEventListener("click", function (e) {
      var b = e.target.closest("[data-prov]"); if (!b) return;
      selectedProv = b.dataset.prov;
      body.querySelectorAll("[data-prov]").forEach(function (x) { x.classList.toggle("on", x === b); });
      var pv = PROVIDERS.find(function (x) { return x.id === selectedProv; });
      if (pv) {
        if (pv.baseUrl) $("aiBaseUrl").value = pv.baseUrl;
        if (pv.model) $("aiModel").value = pv.model;
      }
    });

    function readCfgForm() {
      var out = {
        provider: selectedProv,
        baseUrl: $("aiBaseUrl").value.trim(),
        model: $("aiModel").value.trim(),
        batchSize: Number($("aiBatch").value) || 15,
        temperature: Number($("aiTemp").value),
        timeoutSec: Number($("aiTimeout").value) || 90,
        maskShop: $("aiMaskShop").checked
      };
      var k = $("aiKey").value.trim();
      if (k) out.apiKey = k;
      return out;
    }

    $("aiCfgTest").onclick = async function () {
      var form = readCfgForm();
      var msgEl = $("aiCfgMsg");
      msgEl.className = "mhint";
      msgEl.textContent = "正在测试连接…";
      var ok = await ensureHostPermission(form.baseUrl);
      if (!ok) { msgEl.className = "mhint warn"; msgEl.textContent = "未授予访问该域名的权限"; return; }
      var res = await send("ai:test", { cfg: form });
      msgEl.className = "mhint" + (res.ok ? " ok" : " warn");
      msgEl.textContent = res.msg || (res.ok ? "连接成功" : "连接失败");
    };

    $("aiCfgSave").onclick = async function () {
      var form = readCfgForm();
      await ensureHostPermission(form.baseUrl);
      var res = await send("ai:saveCfg", { cfg: form });
      if (res && res.ok) {
        state.aiCfg = res.cfg;
        m.classList.remove("show");
        toast("AI 设置已保存", "ok");
      } else {
        $("aiCfgMsg").className = "mhint warn";
        $("aiCfgMsg").textContent = (res && res.msg) || "保存失败";
      }
    };

    m.classList.add("show");
  }

  /* ---------------- 弹窗 2：编辑分析预设方案 ---------------- */
  function openPresetModal() {
    var m = ensureModal("aiPresetModal", "⚙ 编辑分析方案与硬标准阈值", 720);
    var body = m.querySelector(".mbody");
    var foot = m.querySelector(".mfoot");
    var preset = activePreset();
    var th = preset.thresholds;

    body.innerHTML =
      '<div class="aim-grid2">' +
        '<div class="fld"><label>方案名称<i>*</i></label><input type="text" id="apName" value="' + esc(preset.name) + '"></div>' +
        '<div class="fld"><label>默认统计窗口</label><select id="apDays">' +
          '<option value="7"' + (preset.days === 7 ? " selected" : "") + '>近 7 天</option>' +
          '<option value="14"' + (preset.days === 14 ? " selected" : "") + '>近 14 天</option>' +
          '<option value="30"' + (preset.days === 30 ? " selected" : "") + '>近 30 天</option>' +
          '<option value="0"' + (preset.days === 0 ? " selected" : "") + '>全部导入数据</option>' +
        "</select></div>" +
      "</div>" +
      '<div class="aim-sec"><h4>🔥 亏损红线（本地先精准算账，AI 结合走势定性）</h4>' +
        '<div class="aim-grid2">' +
          '<div class="fld"><label>持续亏损天数（连续 ≥ N 天）</label><input type="number" id="apConsec" min="1" max="30" value="' + th.consecLossDays + '"></div>' +
          '<div class="fld"><label>单日大额亏损线（元）</label><input type="number" id="apL1" min="1" step="5" value="' + th.bigLoss1d + '"></div>' +
          '<div class="fld"><label>3日累计大额亏损线（元）</label><input type="number" id="apL3" min="1" step="10" value="' + th.bigLoss3d + '"></div>' +
          '<div class="fld"><label>7日累计大额亏损线（元）</label><input type="number" id="apL7" min="1" step="10" value="' + th.bigLoss7d + '"></div>' +
        "</div>" +
      "</div>" +
      '<div class="aim-sec"><h4>🟢 盈利良好 & 防偶发单虚假高利润率</h4>' +
        '<div class="aim-grid2">' +
          '<div class="fld"><label>盈利良好利润率门槛（%）</label><input type="number" id="apGoodPr" min="1" max="95" value="' + th.goodProfitRate + '"></div>' +
          '<div class="fld"><label>稳定成交：活跃天数占比 ≥（%）</label><input type="number" id="apStable" min="10" max="100" step="5" value="' + Math.round(th.minStableRatio * 100) + '"></div>' +
          '<div class="fld"><label>防偶发单：最高单日占比 ≤（%）</label><input type="number" id="apTop1" min="20" max="100" step="5" value="' + Math.round(th.maxTop1DayShare * 100) + '"></div>' +
          '<div class="fld"><label>稳定最低日均成交额（元）</label><input type="number" id="apMinDay" min="0" step="10" value="' + th.minDailyAmount + '"></div>' +
        "</div>" +
      "</div>" +
      '<div class="aim-sec"><h4>筛选范围</h4>' +
        '<div class="aim-grid3">' +
          '<div class="fld"><label>最低推广费过滤（元）</label><input type="number" id="apMinAd" min="0" value="' + (preset.minAd || 0) + '"></div>' +
          '<div class="fld"><label>最低成交额过滤（元）</label><input type="number" id="apMinAmt" min="0" value="' + (preset.minAmount || 0) + '"></div>' +
          '<div class="fld" style="justify-content:flex-end"><label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-top:18px"><input type="checkbox" id="apIncNoAd"' + (preset.includeNoAd ? " checked" : "") + '> 包含无推广费链接</label></div>' +
        "</div>" +
      "</div>" +
      '<div class="fld"><label>自定义补充规则（用大白话写你的生意经，内置 AI 与本地 Agent 共用）</label><textarea id="apPrompt" rows="3" placeholder="例如：新品测款前5天允许小亏，不要轻易建议关停…">' + esc(preset.customPrompt || "") + "</textarea></div>";

    foot.innerHTML =
      '<span class="mhint">修改后的预设会随坚果云同步，也会同步推送给本地 Agent 接口</span>' +
      (state.profile.presets.length > 1 ? '<button type="button" class="btn danger" id="apDel">删除方案</button>' : "") +
      '<button type="button" class="btn" id="apSaveAs">另存为新方案</button>' +
      '<button type="button" class="btn primary" id="apSave">保存当前方案</button>';

    function readPresetForm() {
      return {
        name: $("apName").value.trim() || "未命名方案",
        days: Number($("apDays").value) || 0,
        minAd: Math.max(0, Number($("apMinAd").value) || 0),
        minAmount: Math.max(0, Number($("apMinAmt").value) || 0),
        includeNoAd: $("apIncNoAd").checked,
        customPrompt: $("apPrompt").value.trim(),
        thresholds: core.normThresholds({
          consecLossDays: Number($("apConsec").value),
          bigLoss1d: Number($("apL1").value),
          bigLoss3d: Number($("apL3").value),
          bigLoss7d: Number($("apL7").value),
          goodProfitRate: Number($("apGoodPr").value),
          minStableRatio: (Number($("apStable").value) || 70) / 100,
          maxTop1DayShare: (Number($("apTop1").value) || 55) / 100,
          minDailyAmount: Number($("apMinDay").value)
        }),
        updatedAt: Date.now()
      };
    }

    $("apSave").onclick = async function () {
      Object.assign(preset, readPresetForm());
      state.daysOverride = null;
      await saveProfile(true);
      m.classList.remove("show");
      renderView();
      toast("分析方案已保存", "ok");
    };
    $("apSaveAs").onclick = async function () {
      var data = readPresetForm();
      var item = Object.assign({ id: "p_" + Date.now().toString(36), desc: "" }, data);
      if (item.name === preset.name) item.name = item.name + "（副本）";
      state.profile.presets.push(item);
      state.profile.activePresetId = item.id;
      state.daysOverride = null;
      await saveProfile(true);
      m.classList.remove("show");
      renderView();
      toast("已另存为新方案「" + item.name + "」", "ok");
    };
    var delBtn = $("apDel");
    if (delBtn) {
      delBtn.onclick = async function () {
        var delId = preset.id;
        state.profile.presets = state.profile.presets.filter(function (x) { return x.id !== delId; });
        state.profile.deletedPresetIds[delId] = Date.now();
        state.profile.activePresetId = state.profile.presets[0].id;
        state.daysOverride = null;
        await saveProfile(true);
        m.classList.remove("show");
        renderView();
        toast("已删除方案", "warn");
      };
    }
    m.classList.add("show");
  }

  /* ---------------- 弹窗 3：三本档案（习惯本 · 纠偏日志 · 实战画像） ---------------- */
  function openProfileModal(tabName) {
    var curTab = tabName || "habits";
    var m = ensureModal("aiProfileModal", "🧠 三本档案 · 个人操盘习惯与学习日志", 760);
    var body = m.querySelector(".mbody");
    var foot = m.querySelector(".mfoot");

    function paint() {
      var habits = state.profile.habits || [];
      var fb = state.profile.feedback || [];
      var st = state.actionStats || { summary: { total: 0 }, topActions: [] };

      var tabBar =
        '<div class="aim-tabs">' +
          '<button type="button" class="btn ghost' + (curTab === "habits" ? " on" : "") + '" data-ptab="habits">② 个人操盘习惯本（' + habits.length + '）</button>' +
          '<button type="button" class="btn ghost' + (curTab === "feedback" ? " on" : "") + '" data-ptab="feedback">📝 纠偏与修改日志（' + fb.length + '）</button>' +
          '<button type="button" class="btn ghost' + (curTab === "stats" ? " on" : "") + '" data-ptab="stats">③ 历史实战画像（' + st.summary.total + '次）</button>' +
        "</div>";

      var inner = "";
      if (curTab === "habits") {
        var listHtml = habits.length
          ? habits.map(function (h) {
              return '<div class="aim-item"><div class="it-main">' + esc(h.text) +
                '<div class="it-meta">来源：' + (h.source === "init" ? "默认规则" : h.source === "ai_approved" ? "AI 提炼并经你批准" : "手动添加") + "</div></div>" +
                '<button type="button" class="btn ghost" data-h-del="' + esc(h.id) + '" style="padding:3px 8px;font-size:var(--fs-xs)">删除</button></div>';
            }).join("")
          : '<div style="padding:18px;text-align:center;color:var(--text3)">还没有习惯便签，可以在下方添加，或让 AI / 本地 Agent 从纠偏里帮你总结。</div>';

        inner =
          '<div style="display:flex;gap:6px"><input type="text" id="newHabitInput" placeholder="输入一条你的操盘习惯（如：刚换主图3天内轻微亏损先观察不关停）" style="flex:1;padding:7px 10px;border-radius:10px;border:1px solid var(--border2);background:var(--panel2);color:var(--text)">' +
            '<button type="button" class="btn primary" id="addHabitBtn">＋ 添加</button></div>' +
          '<div style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto">' + listHtml + "</div>" +
          '<div class="aim-sec"><h4>✨ 让内置 AI 复盘纠偏与台账，提炼优化建议（不会自动覆盖，弹出建议单由你勾选）</h4>' +
            '<div style="display:flex;gap:6px"><input type="text" id="optBossNote" placeholder="可选：顺便告诉 AI 你最近的想法，如「我觉得30元单日亏对高客单太严了」" style="flex:1;padding:6px 10px;border-radius:9px;border:1px solid var(--border2);background:var(--panel);color:var(--text)">' +
            '<button type="button" class="btn primary" id="runHabitOpt">✨ 生成修改建议单</button></div>' +
          "</div>";
      } else if (curTab === "feedback") {
        inner = fb.length
          ? '<div style="display:flex;flex-direction:column;gap:6px;max-height:360px;overflow:auto">' + fb.map(function (f) {
              var txt = f.type === "plan_diff"
                ? ('<b>计划采纳修改</b> · ID ' + esc(f.linkId) + '：AI 建议「' + esc(f.aiSuggestion) + '」 → 你实际填了「' + esc(f.userActual) + "」")
                : ('<b>分类纠偏</b> · ID ' + esc(f.linkId) + '：AI 判「' + esc(f.aiCategory) + '」 → 你改为「' + esc(f.userCategory) + "」" + (f.userNote ? (" · 理由：" + esc(f.userNote)) : ""));
              return '<div class="aim-item"><div class="it-main">' + txt + '<div class="it-meta">' + fmtTime(f.at) + " · " + esc(f.shop || "") + " " + esc(f.title || "") + "</div></div>" +
                '<button type="button" class="btn ghost" data-fb-del="' + esc(f.id) + '" style="padding:3px 8px;font-size:var(--fs-xs)">删</button></div>';
            }).join("") + "</div>"
          : '<div style="padding:26px;text-align:center;color:var(--text3)">在诊断卡片上点「👎 判得不对」，或在「＋ 加入核查待办」中修改并保存草案，可在这里回顾。</div>';
      } else {
        var s = st.summary;
        var rowsHtml = (st.topActions || []).length
          ? st.topActions.map(function (a) {
              return '<div class="aim-item"><div class="it-main"><b>' + esc(a.name) + '</b><div class="it-meta">共 ' + a.total + " 次 · 有效 " + a.up + " / 无效 " + a.down + " / 持平 " + a.flat + " / 观察中 " + a.watch + "</div></div>" +
                '<span style="font-weight:600;color:' + (a.winRate != null && a.winRate >= 50 ? "var(--pos)" : "var(--text2)") + '">' + (a.winRate != null ? ("有效率 " + a.winRate + "%") : "待判定") + "</span></div>";
            }).join("")
          : '<div style="padding:20px;text-align:center;color:var(--text3)">还没有付费调整记录，记过几次投放调整后这里会自动汇总你最擅长的调整打法。</div>';
        inner =
          '<div style="font-size:var(--fs-sm);color:var(--text2)">历史台账共 <b>' + s.total + "</b> 条调整：有效 <b style=\"color:var(--pos)\">" + s.up + "</b> · 无效 <b style=\"color:var(--neg)\">" + s.down + "</b> · 持平 " + s.flat + " · 观察中 " + s.watch + "</div>" +
          '<div style="display:flex;flex-direction:column;gap:6px;max-height:330px;overflow:auto">' + rowsHtml + "</div>";
      }

      body.innerHTML = tabBar + inner;
      foot.innerHTML =
        '<span class="mhint" id="profHint">三本档案会随坚果云云同步，也会同步提供给本地 Codex / WorkBuddy 读取</span>' +
        '<button type="button" class="btn primary" data-aim-close="1">完成</button>';

      body.querySelectorAll("[data-ptab]").forEach(function (b) {
        b.onclick = function () { curTab = b.dataset.ptab; paint(); };
      });
      var addBtn = $("addHabitBtn");
      if (addBtn) {
        addBtn.onclick = async function () {
          var inp = $("newHabitInput");
          var txt = (inp.value || "").trim();
          if (!txt) return toast("请先写一条操盘习惯", "warn");
          var now = Date.now();
          state.profile.habits.push({
            id: "h_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 5),
            text: txt,
            source: "manual",
            createdAt: new Date(now).toISOString(),
            updatedAt: now
          });
          await saveProfile(true);
          paint();
          toast("已加入个人操盘习惯本", "ok");
        };
      }
      body.querySelectorAll("[data-h-del]").forEach(function (b) {
        b.onclick = async function () {
          var id = b.dataset.hDel;
          state.profile.habits = state.profile.habits.filter(function (h) { return h.id !== id; });
          state.profile.deletedHabitIds[id] = Date.now();
          await saveProfile(true);
          paint();
        };
      });
      body.querySelectorAll("[data-fb-del]").forEach(function (b) {
        b.onclick = async function () {
          var id = b.dataset.fbDel;
          state.profile.feedback = state.profile.feedback.filter(function (f) { return f.id !== id; });
          await saveProfile(true);
          paint();
          renderView();
        };
      });
      var optBtn = $("runHabitOpt");
      if (optBtn) {
        optBtn.onclick = async function () {
          var note = ($("optBossNote").value || "").trim();
          if (!(state.profile.feedback || []).length && !note && !(state.actionStats && state.actionStats.summary.total)) {
            toast("目前还没有纠偏记录或额外想法，先补充一句你的想法再点生成", "warn");
            return;
          }
          var cfgR = await send("ai:getCfg");
          if (cfgR && cfgR.ok) state.aiCfg = cfgR.cfg;
          var cfg = state.aiCfg || {};
          if (!cfg.baseUrl || !cfg.model) { openAiCfgModal(); return; }
          var ok = await ensureHostPermission(cfg.baseUrl);
          if (!ok) return toast("未授予访问该 AI 接口域名的权限", "err");

          optBtn.disabled = true;
          optBtn.textContent = "正在复盘…";
          try {
            var req = core.buildHabitOptimizePrompt(state.profile, state.actionStats, note);
            var resp = await send("ai:chat", { runId: "opt_" + Date.now(), messages: req.messages, jsonMode: true });
            if (!resp || !resp.ok) throw new Error((resp && resp.msg) || "调用失败");
            var parsed = core.extractJson(resp.content);
            var prop = {
              id: "local_opt_" + Date.now(),
              at: Date.now(),
              agent: "内置 AI（" + (cfg.model || "") + "）",
              title: parsed.title || "AI 复盘提炼的规则与习惯建议",
              note: parsed.note || "",
              ruleUpdates: parsed.ruleUpdates || null,
              planSuggestions: [],
              _localOnly: true
            };
            m.classList.remove("show");
            openProposalReviewModal([prop]);
          } catch (e) {
            toast("生成建议失败：" + ((e && e.message) || e), "err");
          } finally {
            optBtn.disabled = false;
            optBtn.textContent = "✨ 生成修改建议单";
          }
        };
      }
    }

    paint();
    m.classList.add("show");
  }

  /* ---------------- 弹窗 4：审核规则修改建议单 / 外部计划提议 ---------------- */
  function openProposalReviewModal(list) {
    var proposals = list || state.extProposals;
    if (!proposals || !proposals.length) { toast("目前没有待审核的建议单"); return; }
    var prop = proposals[0];
    var m = ensureModal("aiPropModal", "✨ 审核修改建议单（勾选确认后生效）", 740);
    var body = m.querySelector(".mbody");
    var foot = m.querySelector(".mfoot");

    var ru = prop.ruleUpdates || {};
    var targetPreset = state.profile.presets.find(function (p) { return p.id === (ru.presetId || state.profile.activePresetId); }) || activePreset();
    var sections = "";

    /* 1. 阈值改动对比 */
    if (ru.thresholdsPatch && typeof ru.thresholdsPatch === "object") {
      var thRows = Object.keys(ru.thresholdsPatch).filter(function (k) { return k in core.DEFAULT_THRESHOLDS; }).map(function (k) {
        var meta = core.THRESHOLD_LABELS[k];
        var oldVal = targetPreset.thresholds[k];
        var newVal = Number(ru.thresholdsPatch[k]);
        var fmt = function (v) { return meta.isRatio ? (Math.round(v * 100) + "%") : (v + " " + meta.unit); };
        return '<label class="aim-item" style="cursor:pointer"><input type="checkbox" data-prop-key="th:' + esc(k) + '" checked>' +
          '<div class="it-main"><b>' + esc(meta.name) + '</b>：' + esc(fmt(oldVal)) + ' → <b style="color:var(--accent)">' + esc(fmt(newVal)) + '</b><div class="it-meta">作用于方案「' + esc(targetPreset.name) + "」</div></div></label>";
      }).join("");
      if (thRows) sections += '<div class="aim-sec"><h4>🎚 硬标准阈值微调</h4>' + thRows + "</div>";
    }

    /* 2. 追加自定义规则 */
    if (ru.customPromptAppend) {
      sections += '<div class="aim-sec"><h4>📌 追加方案自定义规则</h4>' +
        '<label class="aim-item" style="cursor:pointer"><input type="checkbox" data-prop-key="prompt:append" checked>' +
        '<div class="it-main">' + esc(ru.customPromptAppend) + "</div></label></div>";
    }

    /* 3. 新增 / 删除个人习惯 */
    if (Array.isArray(ru.addHabits) && ru.addHabits.length) {
      var hRows = ru.addHabits.map(function (h, idx) {
        var txt = typeof h === "string" ? h : (h && h.text) || "";
        if (!txt) return "";
        return '<label class="aim-item" style="cursor:pointer"><input type="checkbox" data-prop-key="addHabit:' + idx + '" checked>' +
          '<div class="it-main">➕ ' + esc(txt) + "</div></label>";
      }).join("");
      if (hRows) sections += '<div class="aim-sec"><h4>🧠 新增个人操盘习惯</h4>' + hRows + "</div>";
    }
    if (Array.isArray(ru.removeHabitIds) && ru.removeHabitIds.length) {
      var rmRows = ru.removeHabitIds.map(function (id, idx) {
        var oldH = (state.profile.habits || []).find(function (x) { return x.id === id; });
        if (!oldH) return "";
        return '<label class="aim-item" style="cursor:pointer"><input type="checkbox" data-prop-key="rmHabit:' + idx + '" checked>' +
          '<div class="it-main">🗑️ 移除旧习惯：' + esc(oldH.text) + "</div></label>";
      }).join("");
      if (rmRows) sections += '<div class="aim-sec"><h4>🧹 清理过时习惯</h4>' + rmRows + "</div>";
    }

    /* 4. 调整计划提议 */
    const proposedIds = new Set((Array.isArray(prop.planSuggestions) ? prop.planSuggestions : [])
      .map(p => String(p?.linkId || "").trim().toLowerCase()).filter(Boolean));
    const planScope = currentCacheKey();
    var plans = [...proposedIds].map(id => {
      const d = state.digestMap.get(id), r = reviews.get(id);
      return d && r && !r.pending && (!prop.scopeKey || prop.scopeKey === planScope) ? reviewTask(d, r) : null;
    }).filter(Boolean);
    if (plans.length) {
      var pRows = plans.map(function (pl, idx) {
        return '<label class="aim-item" style="cursor:pointer"><input type="checkbox" data-prop-plan="' + idx + '" checked>' +
          '<div class="it-main"><b>ID ' + esc(pl.linkId) + " · " + esc(pl.item || pl.plan || "调整") + "</b>" +
            (pl.before || pl.after ? ("：" + esc(pl.before || "—") + " → " + esc(pl.after || "—")) : "") +
            '<div class="it-meta">' + esc(pl.reason || "") + (pl.next ? (" · 后续：" + esc(pl.next)) : "") + "</div></div></label>";
      }).join("");
      sections += '<div class="aim-sec"><h4>🗓 建议加入「调整计划」清单（共 ' + plans.length + ' 条）</h4>' + pRows + "</div>";
    }

    const hasRuleItems = sections.includes("data-prop-key=");
    if (proposedIds.size > plans.length) sections += `<p class="mhint">${proposedIds.size - plans.length} 个链接已在待办中或不属于当前报表范围。</p>`;
    if (!sections) {
      sections = '<div style="padding:20px;text-align:center;color:var(--text3)">这份建议单里没有具体变更项。</div>';
    }

    body.innerHTML =
      '<div style="font-size:var(--fs-sm);color:var(--text2);line-height:1.6">来源：<b>' + esc(prop.agent || "AI") + "</b> · " + esc(hasRuleItems ? prop.title || "规则修改建议" : "链接核查待办") +
        (hasRuleItems && prop.note ? ('<div style="margin-top:4px;color:var(--text)">' + esc(prop.note) + "</div>") : "") + "</div>" +
      sections;

    foot.innerHTML =
      '<span class="mhint">只有勾选的条目会被写入，未勾选的保持原样</span>' +
      '<button type="button" class="btn ghost" id="propDismiss">全部忽略</button>' +
      '<button type="button" class="btn primary" id="propApply">同意并应用所选</button>';
    const updateApply = () => { $("propApply").disabled = !body.querySelector("input:checked"); };
    body.onchange = updateApply;
    updateApply();

    $("propDismiss").onclick = async function () {
      if (!prop._localOnly) {
        await send("bridge:ack", { payload: { id: prop.id, status: "dismissed" } });
        state.extProposals = state.extProposals.filter(function (x) { return x.id !== prop.id; });
      }
      m.classList.remove("show");
      renderView();
      toast("已忽略该建议单");
    };

    $("propApply").onclick = async function () {
      if (plans.length && planScope !== currentCacheKey()) return openProposalReviewModal([prop]);
      var selKeys = new Set();
      body.querySelectorAll("[data-prop-key]").forEach(function (cb) { if (cb.checked) selKeys.add(cb.dataset.propKey); });
      var addedPlans = 0;
      try { for (const cb of body.querySelectorAll("[data-prop-plan]:checked")) {
        var pl = plans[Number(cb.dataset.propPlan)];
        if (!pl || !pl.linkId) continue;
        const d=state.digests.find(x=>x.code===pl.linkId && board.splitShop(x.shop).shop===pl.shop);
        const id=d?.linkId.toLowerCase();
        if (d && await addReviewTask(d, reviews.get(id))) addedPlans++;
      } } catch (error) { toast("计划未全部保存，可重试："+error.message,"err"); return; }
      if (prop.ruleUpdates && selKeys.size) {
        state.profile = core.applyRuleUpdates(state.profile, prop.ruleUpdates, selKeys);
        (state.profile.feedback || []).forEach(function (f) { f.resolved = true; });
        await saveProfile(true);
      }
      if (!prop._localOnly) {
        await send("bridge:ack", { payload: { id: prop.id, status: "applied" } });
        state.extProposals = state.extProposals.filter(function (x) { return x.id !== prop.id; });
      }
      m.classList.remove("show");
      renderView();
      toast("已应用所选建议" + (addedPlans ? ("，并写入 " + addedPlans + " 条调整计划") : ""), "ok");
    };

    m.classList.add("show");
  }

  /* ---------------- 弹窗 5：复制分析包 & 粘贴回填（免 Key 备用） ---------------- */
  let guideSections;
  async function openHelp() {
    const m = ensureModal("boardHelpModal", "使用说明", 720);
    const body = m.querySelector(".mbody"), foot = m.querySelector(".mfoot");
    const clients = [["Codex",">_"],["WorkBuddy","W"],["DeepSeek Harness","DS"],["豆包工作","豆"]];
    body.innerHTML = `<section class="help-intro"><h3>从利润表找到要处理的链接</h3><p>看板按报表计算盈亏、标出严重亏损，并把不同 AI 对同一商品的判断放在一起。平衡投产是按区间利润估算的盈亏参考。</p></section>
      <ol class="help-steps"><li><b>导入报表</b><span>在明细页点「导入表格」或「一键抓取」。顶部亏损提醒可直接定位链接。</span></li><li><b>获取诊断</b><span>在已连接的 Agent 中发“分析投放链接”。用网页版 AI 时，在「AI 诊断」复制分析包，再填入来源并粘贴回复。</span></li><li><b>对照后跟进</b><span>按来源或商品查看近期经营数据和各家判断。点「查看链接明细」看逐日表现与调整记录，展开「诊断时数据」可对照原报告。</span></li></ol>
      <section class="aim-sec"><h4>连接你使用的 Agent</h4><p>点一个图标复制专属设置说明，再粘贴进这个 Agent 的本机聊天。</p><div class="help-agents">${clients.map(([name,icon],i) => `<button type="button" class="help-agent" data-setup="${name}" aria-label="复制 ${name} 接入说明" disabled><span class="help-symbol symbol-${i}" aria-hidden="true">${esc(icon)}</span>${name}</button>`).join("")}</div><div id="helpCopyStatus" role="status"></div></section>`;
    foot.innerHTML = '<button type="button" class="btn" data-aim-close="1">关闭</button>';
    m.classList.add("show");
    try {
      if (!guideSections) {
        const response = await fetch(chrome.runtime.getURL("Agent接入说明.md"));
        if (!response.ok) throw Error("读取随插件安装的接入说明失败，请重新加载插件。");
        const parts = (await response.text()).replace(/\r\n/g,"\n").split(/^## /m).slice(1);
        guideSections = new Map(parts.map(part => { const n = part.indexOf("\n"); return [part.slice(0,n),part.slice(n+1).trim()]; }));
      }
      for (const b of body.querySelectorAll("[data-setup]")) {
        b.disabled = false;
        b.onclick = async () => {
          const name = b.dataset.setup, text = ["请完成「投放利润看板」的 " + name + " 接入。", ...["准备", name, "验收与日常使用"].map(key => guideSections.get(key))].join("\n\n");
          const status = $("helpCopyStatus");
          try { await navigator.clipboard.writeText(text); status.textContent = `已复制。打开 ${name} 的本机聊天，粘贴并发送。`; }
          catch { status.innerHTML = '<textarea class="aim-code" aria-label="接入说明" readonly></textarea>'; const area = status.firstChild; area.value = text; area.select(); if (document.execCommand("copy")) status.textContent = `已复制 ${name} 接入说明`; else toast("说明已选中，可按 Ctrl+C 复制", "warn"); }
        };
      }
    } catch (error) { $("helpCopyStatus").textContent = error.message; }
  }

  async function openCopyPackModal() {
    var m = ensureModal("aiPackModal", "📋 免 Key 备用 · 复制分析包 / 粘贴结果回填", 760);
    var body = m.querySelector(".mbody");
    var foot = m.querySelector(".mfoot");
    var preset = activePreset();
    var take = state.digests.slice(0, 60);
    const packKey = currentCacheKey(), packRevision = state.revision, packIds = new Set(take.map(d => d.linkId.toLowerCase()));
    var req = core.buildBatchPrompt(take, {
      preset: preset,
      habits: state.profile.habits,
      feedback: state.profile.feedback,
      actionStats: state.actionStats,
      scope: state.scope,
      maskShop: !!(state.aiCfg && state.aiCfg.maskShop)
    });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([packKey, req.messages])));
    const packTag = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join("");
    var fullText = req.messages[0].content + "\n\n" + req.messages[1].content + "\n请在回复 JSON 的顶层同时原样返回这些标记：" + JSON.stringify({scopeKey:packTag,reportId:crypto.randomUUID()});
    const webNames = new Set(["ChatGPT","豆包","DeepSeek","Kimi","通义千问","Claude", ...[...reportView.catalog.values()].filter(r => r.source === "web_ai").map(r => r.agent)]);

    body.innerHTML =
      '<div class="aim-sec"><h4>第 1 步：复制打包好的数据与规则（含前 ' + take.length + ' 个链接），直接发给任意网页版 AI</h4>' +
        '<textarea class="aim-code" id="aiPackOut" readonly>' + esc(fullText) + "</textarea>" +
        '<div><button type="button" class="btn primary" id="aiPackCopy">一键复制全部内容</button></div>' +
      "</div>" +
      '<div class="aim-sec"><h4>保存网页版 AI 的回复</h4><label>网页版 AI 名称 <input id="aiWebSource" list="webProviders" placeholder="选择或输入，例如 ChatGPT" maxlength="80"></label><datalist id="webProviders">' + [...webNames].map(n => `<option>${esc(n)}</option>`).join("") + '</datalist>' +
        '<textarea class="aim-code" id="aiPackIn" placeholder=\'把 AI 回复粘贴在这里（含 {"items":[...]}）\'></textarea>' +
        '<label id="packScopeCheck" hidden><input id="packScopeConfirmed" type="checkbox"> 我已核对：回复来自上面这份报表和分析范围。</label>' +
      "</div>";

    foot.innerHTML =
      '<span class="mhint" id="aiPackMsg">单文件网页 AI 也能用，不用配 API Key</span>' +
      '<button type="button" class="btn" data-aim-close="1">关闭</button>' +
      '<button type="button" class="btn primary" id="aiPackImport">保存报告</button>';

    $("aiPackCopy").onclick = function () {
      navigator.clipboard.writeText(fullText).then(function () {
        toast("已复制分析数据包，可直接粘贴到网页版 AI", "ok");
      }).catch(function () {
        $("aiPackOut").select();
        document.execCommand("copy");
        toast("已复制分析数据包", "ok");
      });
    };

    $("aiPackImport").onclick = async function () {
      var raw = ($("aiPackIn").value || "").trim();
      if (!raw) { $("aiPackMsg").textContent = "请先粘贴 AI 返回的 JSON"; return; }
      try {
        const sourceName = $("aiWebSource").value.trim();
        if (!sourceName) throw Error("请填这份报告的网页版 AI 名称");
        var parsed = core.extractJson(raw);
        if (parsed.scopeKey && parsed.scopeKey !== packTag && parsed.scopeKey !== packKey) throw Error("回复属于另一份报表或范围，请切回原报表导入");
        if (!parsed.scopeKey && !$("packScopeConfirmed").checked) { $("packScopeCheck").hidden = false; throw Error("回复没有报表标记，请核对后勾选确认"); }
        var norm = core.normalizeDiagnosisItems(parsed);
        if (!norm.items.length) throw new Error("没有识别到有效诊断条目（需要含 linkId）");
        var map = new Map();
        if (packKey !== currentCacheKey() || packRevision !== state.revision) throw new Error("报表或分析依据已变化，请重新打开并复制分析包");
        norm.items.forEach(function (it) { const id = it.linkId.toLowerCase(); if (packIds.has(id)) map.set(id, it); });
        if (!map.size) throw new Error("这份分析包没有匹配的链接");
        state.activeResult = {
          source: "web_ai",
          id: typeof parsed.reportId === "string" && /^[\da-f-]{36}$/i.test(parsed.reportId) ? parsed.reportId : "",
          agent: sourceName,
          at: Date.now(),
          presetId: preset.id,
          items: map
        };
        $("aiPackImport").disabled = true;
        const saved = await saveResultToCache(state.activeResult);
        reportView.live();
        m.classList.remove("show");
        renderView();
        toast(saved?.duplicate ? "这份回复已保存。要另做一份，请复制新的分析包。" : "已导入 " + map.size + " 条 AI 诊断卡片", "ok");
      } catch (e) {
        $("aiPackMsg").className = "mhint warn";
        $("aiPackMsg").textContent = "解析失败：" + ((e && e.message) || e);
      } finally { $("aiPackImport").disabled = false; }
    };

    m.classList.add("show");
  }

  /* ---------------- 弹窗 6：本地 Agent 接口（Codex / WorkBuddy） ---------------- */
  async function openBridgeModal() {
    var r = await send("bridge:getCfg");
    if (r && r.ok) state.bridgeCfg = r.cfg;
    var c = state.bridgeCfg || { enabled: true, url: "http://127.0.0.1:3847", token: "", autoPush: true, pollSec: 10 };
    var m = ensureModal("aiBridgeModal", "🔌 本机 Agent 连接", 700);
    var body = m.querySelector(".mbody");
    var foot = m.querySelector(".mfoot");

    var agentPrompt =
      "请读取我本机投放利润看板接口 " + (c.url || "http://127.0.0.1:3847") + "/api/snapshot" +
      "（里面有每个链接的精确盈亏/连亏天数/稳定度指标、我的分析预设、个人操盘习惯本、纠偏记录与历史调整记录）。" +
      "请按已保存的方案和习惯分类，从每条链接的 review.evidenceKeys 选证据，附核查方向 focus 和适用的 habitId。平衡投产仅作区间盈亏参考。原样附上快照的 scopeKey，通过 POST " + (c.url || "http://127.0.0.1:3847") + "/api/diagnosis 推回诊断，看板将自动匹配。";

    var statusTxt = state.bridgeOnline
      ? ("在线 · 已同步 " + (state.bridgeHealth ? (state.bridgeHealth.linkCount + " 个链接 / " + state.bridgeHealth.rowCount + " 行") : ""))
      : "离线 · 首次使用请运行连接包里的「启用本机Agent.cmd」";

    body.innerHTML =
      '<div class="aim-sec"><h4><span class="ai-dot' + (state.bridgeOnline ? " on" : "") + '"></span>接口状态：' + esc(statusTxt) + '</h4>' +
        '<div class="aim-grid2">' +
          '<div class="fld"><label>本地接口地址（仅限本机 127.0.0.1）</label><input type="text" id="brUrl" value="' + esc(c.url || "http://127.0.0.1:3847") + '"></div>' +
          '<div class="fld"><label>访问令牌（可选，未设 BRIDGE_TOKEN 时留空）</label><input type="password" id="brToken" value="' + esc(c.token || "") + '" placeholder="默认留空免密"></div>' +
        "</div>" +
        '<div style="display:flex;gap:16px;flex-wrap:wrap;font-size:var(--fs-sm);color:var(--text2)">' +
          '<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="brEnabled"' + (c.enabled ? " checked" : "") + '> 启用本地接口联动</label>' +
          '<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="brAutoPush"' + (c.autoPush ? " checked" : "") + '> 导入/抓取/改规则时自动推送最新数据</label>' +
        "</div>" +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
          '<button type="button" class="btn" id="brPing">检测连接</button>' +
          '<button type="button" class="btn primary" id="brPushNow">📤 立即推送最新数据</button>' +
          '<button type="button" class="btn" id="brPullNow">📥 拉取 Agent 回推结果</button>' +
        "</div>" +
      "</div>" +
      '<div class="aim-sec"><h4>在本机 Agent 里发送“分析投放链接”</h4><div>首次运行连接包中的「启用本机Agent.cmd」。WorkBuddy 在自定义连接器中信任并启用 ledger_board。豆包工作按「豆包工作连接.txt」添加连接器，在新工作任务中选「本地电脑」。报告完成后回明细点「查看报告」。</div>' +
        '<textarea class="aim-code" id="brPrompt" style="min-height:84px" readonly>' + esc(agentPrompt) + "</textarea>" +
        '<div style="display:flex;gap:8px;align-items:center"><button type="button" class="btn" id="brCopyPrompt">复制给本地 Agent</button>' +
          '<span style="font-size:var(--fs-xs);color:var(--text3)">详细接口与 MCP 挂接配置见项目内 <code>bridge/AGENT_API.md</code></span></div>' +
      "</div>";

    foot.innerHTML =
      '<span class="mhint" id="brMsg"></span>' +
      '<button type="button" class="btn" data-aim-close="1">关闭</button>' +
      '<button type="button" class="btn primary" id="brSave">保存配置</button>';

    function readBrForm() {
      return {
        enabled: $("brEnabled").checked,
        url: $("brUrl").value.trim() || "http://127.0.0.1:3847",
        token: $("brToken").value.trim(),
        autoPush: $("brAutoPush").checked
      };
    }

    $("brPing").onclick = async function () {
      var msg = $("brMsg");
      msg.className = "mhint";
      msg.textContent = "正在检测本地接口…";
      var res = await send("bridge:ping", { cfg: readBrForm() });
      state.bridgeOnline = !!(res && res.ok);
      state.bridgeHealth = res && res.health ? res.health : null;
      msg.className = "mhint" + (state.bridgeOnline ? " ok" : " warn");
      msg.textContent = state.bridgeOnline
        ? ("连接正常 · 数据目录：" + ((res.health && res.health.dataDir) || "bridge/data"))
        : ((res && res.msg) || "无法连接");
      if (board.getView() === "ai") renderView();
    };

    $("brPushNow").onclick = async function () {
      var saveR = await send("bridge:saveCfg", { cfg: readBrForm() });
      if (!saveR || !saveR.ok) { $("brMsg").className = "mhint warn"; $("brMsg").textContent = (saveR && saveR.msg) || "地址无效"; return; }
      state.bridgeCfg = saveR.cfg;
      $("brMsg").className = "mhint";
      $("brMsg").textContent = "正在推送最新快照与原始行…";
      var ok = await pushToBridge(true);
      $("brMsg").className = "mhint" + (ok.ok ? " ok" : " warn");
      $("brMsg").textContent = ok.ok
        ? ("已推送 " + (ok.res ? (ok.res.linkCount + " 个链接 / " + ok.res.rowCount + " 行") : "完成"))
        : (ok.msg || "推送失败");
    };

    $("brPullNow").onclick = async function () {
      $("brMsg").className = "mhint";
      $("brMsg").textContent = "正在拉取外部 Agent 结果…";
      var pulled = await pollBridge(true);
      $("brMsg").className = "mhint" + (pulled.ok ? " ok" : " warn");
      $("brMsg").textContent = pulled.msg;
      if (pulled.ok && board.getView() === "ai") renderView();
    };

    $("brCopyPrompt").onclick = function () {
      navigator.clipboard.writeText($("brPrompt").value).then(function () {
        toast("已复制指令，可发给已连接的 Agent", "ok");
      }).catch(function () {
        $("brPrompt").select();
        document.execCommand("copy");
        toast("已复制指令", "ok");
      });
    };

    $("brSave").onclick = async function () {
      var res = await send("bridge:saveCfg", { cfg: readBrForm() });
      if (res && res.ok) {
        state.bridgeCfg = res.cfg;
        scheduleBridgePush("settings");
        m.classList.remove("show");
        toast("本地接口配置已保存", "ok");
      } else {
        $("brMsg").className = "mhint warn";
        $("brMsg").textContent = (res && res.msg) || "保存失败";
      }
    };

    m.classList.add("show");
  }

  /* ---------------- 本地 Bridge 推送与轮询 ---------------- */
  function scheduleBridgePush(reason) {
    if (["scope", "profile", "table"].includes(reason) && board.getRows().length) {
      storageSet({ [SCOPE_KEY]: { table: tableFingerprint(), presetId: activePreset().id, days: state.daysOverride, shops: [...state.shops] } });
    }
    if (!state.bridgeCfg || !state.bridgeCfg.enabled || !state.bridgeCfg.autoPush) return;
    if (board.getRows().length || reason === "table-clear") pushToBridge(false);
  }

  function bridgeDigest(d,r) {
    let opsData=d.ops;
    if(opsData){
      const {stage,basis,stageDate,...rest}=opsData;
      opsData=stage==='新品'||stage==='可能为新品'?{...rest,stage:'可能为新品',basis,stageDate}:rest;
    }
    return {...d,ops:opsData,review:{attention:r.attention,severe:r.severe,watching:r.watching,
      pending:r.pending,escalated:r.escalated,stable:r.stable,unhandled:r.unhandled,evidenceKeys:r.evidenceKeys}};
  }

  async function pushToBridge(force) {
    if (!board || !core || !state.profile) return { ok: false, msg: "尚未初始化" };
    recomputeDigests();
    var verEl = $("verBadge");
    var payload = {
      boardVersion: verEl ? verEl.textContent.trim() : "",
      meta: board.getTableMeta(),
      scope: state.scope,
      headers: board.getHeaders() || [],
      rows: board.getRows() || [],
      scopeKey: currentCacheKey(),
      digests: reviewRows().map(({d,r}) => bridgeDigest(d,r)),
      activePreset: activePreset(),
      aiProfile: state.profile,
      actionStats: state.actionStats,
      records: board.getRecords() || [],
      plans: board.getPlans() || []
    };
    var r = await send("bridge:push", { payload: payload, force: !!force });
    if (r && r.ok) {
      state.bridgeOnline = true;
      if (r.res?.analysisVersion && r.res.scopeKey === currentCacheKey() && r.res.analysisVersion !== state.bridgeHealth?.analysisVersion) {
        state.bridgeHealth = { ...state.bridgeHealth, ...r.res };
        renderView();
      }
    } else if (r && !r.skipped) {
      state.bridgeOnline = false;
    }
    return r || { ok: false, msg: "推送失败" };
  }

  let pollInFlight;
  function pollBridge(manual) {
    if (!pollInFlight) pollInFlight = pullReports(manual).catch(error => {
      toast("报告库读取失败：" + error.message, "err"); return {ok:false, msg:error.message};
    }).finally(() => { pollInFlight = null; });
    return pollInFlight;
  }
  async function pullReports(manual) {
    if (!state.bridgeCfg || (!state.bridgeCfg.enabled && !manual)) {
      return { ok: false, msg: "本地接口未启用" };
    }
    var ping = await send("bridge:ping");
    const previousVersion = state.bridgeHealth?.analysisVersion;
    state.bridgeOnline = !!(ping && ping.ok);
    if (ping?.health) state.bridgeHealth = ping.health;
    if (!state.bridgeOnline) {
      if (board && board.getView() === "ai") updateBridgeDot();
      return { ok: false, msg: (ping && ping.msg) || "本地接口离线" };
    }
    const withFigures = !!ping.health?.reportFigures;
    var pull = await send("bridge:pull", {knownReports:reportView.knownRemoteKeys(withFigures)});
    if (!pull || !pull.ok) return { ok: false, msg: "拉取失败" };

    var gotDiag = pull.diagnosis && pull.diagnosis.diagnosis ? pull.diagnosis.diagnosis : null;
    var gotProps = pull.proposals && Array.isArray(pull.proposals.proposals) ? pull.proposals.proposals : [];
    var changed = previousVersion !== state.bridgeHealth?.analysisVersion;
    for (const key of pull.missing || []) {
      if (reportView.isDeletedRemoteKey(key)) continue;
      const result = await send("bridge:report", {key});
      if (result?.report) { await reportView.save({...result.report,remoteFiguresChecked:withFigures}); changed = true; }
    }

    if (gotDiag && gotDiag.id && Array.isArray(gotDiag.items) && gotDiag.items.length && !reportView.isDeleted(gotDiag)) {
      if (!state.extDiagnosis || externalId(state.extDiagnosis) !== externalId(gotDiag)) {
        state.extDiagnosis = gotDiag;
        changed = true;
      }
      if (gotDiag.scopeKey === currentCacheKey() && externalId(gotDiag) !== state.seenDiagId && state.digests.length && sameAnalysisVersion(gotDiag)) await loadExternalDiagnosis(true);
      else if (![...reportView.catalog.values()].some(r => r.source === "external_agent" && externalId(r) === externalId(gotDiag))) {
        await reportView.save(window.__reports.freeze(gotDiag,reportSnapshot()));
        changed = true;
      }
    }
    var oldIds = state.extProposals.map(function (p) { return p.id; }).join(",");
    var newIds = gotProps.map(function (p) { return p.id; }).join(",");
    if (oldIds !== newIds) {
      state.extProposals = gotProps;
      changed = true;
    }

    updateTabBadge();
    if (changed && board) renderView();
    else updateBridgeDot();

    return {
      ok: true,
      msg: "在线 · 外部诊断 " + (gotDiag ? (gotDiag.items.length + "条") : "无") + " · 待审建议 " + gotProps.length + " 份"
    };
  }

  function updateBridgeDot() {
    var dot = document.querySelector("#aiWrap .ai-dot");
    if (dot) dot.classList.toggle("on", !!state.bridgeOnline);
  }

  async function loadExternalDiagnosis(automatic) {
    var ext = state.extDiagnosis;
    if (!ext || !Array.isArray(ext.items)) return;
    if (reportView.isDeleted(ext)) return;
    if (!sameAnalysisVersion(ext)) return toast("报表依据已更新，请在 Agent 中重新分析投放链接", {kind:"warn"});
    if ((ext.scopeKey && ext.scopeKey !== currentCacheKey()) || (!ext.scopeKey && ext.at && ext.at < board.getTableMeta()?.at)) return toast("这份诊断对应旧报表或其他分析范围，请用当前报表重新分析", {kind:"warn"});
    var map = new Map();
    if (ext.presetId && ext.presetId !== activePreset().id) return toast("请切换到这份诊断使用的分析方案后再加载", {kind:"warn"});
    core.normalizeDiagnosisItems(ext).items.forEach(function (it) {
      const id = it.linkId.toLowerCase();
      if (state.digestMap.has(id)) map.set(id, it);
    });
    if (!map.size) return toast("当前报表范围没有匹配的诊断链接", {kind:"warn"});
    state.activeResult = {
      source: "external_agent",
      id: ext.id,
      analysisVersion: ext.analysisVersion || "",
      agent: ext.agent || "本地 Agent",
      at: ext.at || Date.now(),
      presetId: ext.presetId || activePreset().id,
      items: map
    };
    await saveResultToCache(state.activeResult);
    state.seenDiagId = externalId(ext);
    storageSet({ [SEEN_EXT_KEY]: state.seenDiagId });
    renderView();
    if (!automatic) toast("已加载来自「" + (ext.agent || "本地 Agent") + "」的 " + map.size + " 条诊断卡片", "ok");
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    var wrap = $("aiWrap");
    if (!wrap) return;

    $("agentReportBtn").onclick = () => {
      reportView.live();
      state.bucket = "all";
      state.keyword = "";
      board.switchView("ai");
    };
    $("boardHelp").classList.remove("hidden");
    $("boardHelp").onclick = openHelp;

    $("lossCount").onclick = () => {
      if (lossEntries.length) board.openLinkDetails(lossEntries.map(({d}) => d.code), {...state.scope,productKeys:lossEntries.map(({d})=>d.productKey),fromDate:lossEntries[0].d.ops.yesterdayDate,toDate:lossEntries[0].d.ops.yesterdayDate});
    };
    $("lossStory").onclick = () => { const d=lossEntries[lossIndex]?.d; if(d) board.openLink(d.code,{shops:[d.shop],detailRows:true}); };
    $("lossPause").onclick = () => {
      lossPaused = !lossPaused;
      $("lossPause").textContent = lossPaused ? "继续轮播" : "暂停轮播";
      $("lossPause").setAttribute("aria-pressed", String(lossPaused));
    };
    setInterval(() => {
      if (lossEntries.length < 2 || lossPaused || document.hidden || $("lossTicker").matches(":hover, :focus-within")) return;
      lossIndex = (lossIndex + 1) % lossEntries.length; paintLossStory();
    }, 6500);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[WATCH_KEY]) {
        state.observations = changes[WATCH_KEY].newValue || {}; renderView();
      }
    });

    wrap.addEventListener("click", function (e) {
      var closer = e.target.closest("[data-dx-close]");
      if (closer) closer.closest(".dx-pop")?.removeAttribute("open");
      if (reportView.click(e.target)) return;
      var img = e.target.closest("[data-ai-img]");
      if (img) { board.showLightbox(img.dataset.aiImg); return; }

      var bkt = e.target.closest("[data-ai-bkt]");
      if (bkt) { state.bucket = bkt.dataset.aiBkt || "all"; renderView(); return; }

      var db = e.target.closest("[data-ai-days]");
      if (db) { state.daysOverride = Number(db.dataset.aiDays); renderView(); scheduleBridgePush("scope"); return; }

      var shopBtn = e.target.closest("#aiShopBtn");
      if (shopBtn) {
        e.stopPropagation();
        var map = new Map();
        (board.getRows() || []).forEach(function (r) {
          var s = r["店铺名称"] || "";
          map.set(s, (map.get(s) || 0) + 1);
        });
        var items = Array.from(map.entries())
          .sort(function (a, b) { return String(a[0]).localeCompare(String(b[0]), "zh"); })
          .map(function (kv) { return { value: kv[0], label: kv[0] || "(空)", count: kv[1] }; });
        board.openMultiPick({
          title: "选择店铺（不选 = 全部店铺）",
          items: items,
          sel: state.shops,
          anchor: "#aiShopBtn",
          onOk: function (sel) { state.shops = sel; renderView(); scheduleBridgePush("scope"); }
        });
        return;
      }

      var fbq = e.target.closest("[data-fb-quick]");
      if (fbq) {
        var box = fbq.closest(".ai-fbbox");
        var inp = box && box.querySelector(".ai-fb-note");
        if (inp) {
          var t = fbq.dataset.fbQuick;
          inp.value = inp.value ? (inp.value.indexOf(t) >= 0 ? inp.value : (inp.value + "；" + t)) : t;
          inp.focus();
        }
        return;
      }

      var actEl = e.target.closest("[data-ai-act]");
      if (!actEl) return;
      var act = actEl.dataset.aiAct;
      var link = actEl.dataset.link || "";

      if (act === "opsTable") {
        var opsBox = $("dxOpsTable");
        if (opsBox) { opsBox.open = true; opsBox.scrollIntoView({ behavior: "smooth", block: "start" }); }
      }
      else if (act === "runAi") workbench.start();
      else if (act === "live") { reportView.live(); renderView(); }
      else if (act === "resumeAi") runBuiltinAi(true,actEl.dataset.reportKey);
      else if (act === "cancelAi") cancelBuiltinAi();
      else if (act === "openAiCfg") openAiCfgModal();
      else if (act === "editPreset") openPresetModal();
      else if (act === "openProfile") openProfileModal("habits");
      else if (act === "openBridge") openBridgeModal();
      else if (act === "copyPack") openCopyPackModal();
      else if (act === "openProposals") openProposalReviewModal(state.extProposals);
      else if (act === "loadExtDiag") loadExternalDiagnosis();
      else if (act === "dismissExtDiag") {
        if (state.extDiagnosis) {
          state.seenDiagId = state.extDiagnosis.id;
          storageSet({ [SEEN_EXT_KEY]: state.seenDiagId });
          renderView();
        }
      }
      else if (act === "openDrawer" && link) {const d=state.digestMap.get(link.toLowerCase()); if(d) board.openLink(d.code,{shops:[d.shop],detailRows:true});}
      else if (act === "toPlan" && link) openPlanFromCard(link);
      else if (act === "toggleFb" && link) {
        state.editingFeedbackLink = state.editingFeedbackLink === link ? "" : link;
        renderView();
      }
      else if (act === "closeFb") { state.editingFeedbackLink = ""; renderView(); }
      else if (act === "saveFb" && link) saveCardFeedback(link, actEl.closest(".ai-fbbox"));
    });

    wrap.addEventListener("change", async function (e) {
      var t = e.target;
      /* 选定了要看的报告或对比范围后，收起「历史报告 / 对比范围」浮层 */
      if (t.id === "reportSelect" || t.id === "reportGroup") $("dxPick")?.removeAttribute("open");
      if (reportView.change(t)) return;
      if (t.id === "aiPresetSel") {
        state.profile.activePresetId = t.value;
        state.daysOverride = null;
        await saveProfile(true);
        renderView();
      } else if (t.id === "aiSort") {
        state.sortBy = t.value;
        renderView();
      }
    });

    var kwTimer = null;
    wrap.addEventListener("input", function (e) {
      if (["reportSearch", "reportCardSearch"].includes(e.target.id) && !e.isComposing) {
        const input = e.target, position = input.selectionStart;
        reportView.search(input.id,input.value);
        const next = $(input.id); next?.focus(); next?.setSelectionRange(position,position);
        return;
      }
      if (e.target.id !== "aiSearch") return;
      clearTimeout(kwTimer);
      var val = e.target.value;
      kwTimer = setTimeout(function () {
        state.keyword = val;
        var pos = val.length;
        renderView();
        var inp = $("aiSearch");
        if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (_) {} }
      }, 180);
    });

    /* 图片加载失败占位（遵照 MV3 CSP，不用内联 onerror） */
    wrap.addEventListener("error", function (e) {
      var t = e.target;
      if (t && t.tagName === "IMG" && t.classList.contains("ai-thumb")) {
        t.outerHTML = '<div class="ai-thumb-ph">无图</div>';
      }
    }, true);

    /* 顶部「历史报告」「工具」浮层：点外面或点了会打开弹窗的菜单项后自动收起 */
    document.addEventListener("click", function (e) {
      if (!e.target.isConnected) return; // 本次点击已触发重绘，浮层开合状态由重绘保留
      var closer = e.target.closest("[data-dx-close]");
      document.querySelectorAll(".dx-pop[open]").forEach(function (pop) {
        if (closer ? pop.contains(closer) : !pop.contains(e.target)) pop.removeAttribute("open");
      });
    });

    /* Esc 关闭 AI 相关弹窗 */
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      document.querySelectorAll(".dx-pop[open]").forEach(function (pop) { pop.removeAttribute("open"); });
      ["aiCfgModal", "aiPresetModal", "aiProfileModal", "aiPropModal", "aiPackModal", "aiBridgeModal", "boardHelpModal", "reportProductModal"].forEach(function (id) {
        var m = $(id);
        if (m && m.classList.contains("show")) m.classList.remove("show");
      });
    });

    /* 响应主页面视图切换 & 数据变更 */
    window.addEventListener("board:view", function (e) {
      if (e?.detail?.view === "ai") {
        renderView();
        pollBridge(false);
      }
    });
    window.addEventListener("board:data-changed", function (e) {
      var reason = (e && e.detail && e.detail.reason) || "";
      state.revision++;
      renderView();
      scheduleBridgePush(reason);
    });
    window.addEventListener("board:plan-added", function (e) {
      if (e && e.detail && e.detail.plan) onBoardPlanAdded(e.detail.plan);
    });
  }

  /* ---------------- 启动入口 ---------------- */
  async function boot() {
    if (mounted) return;
    if (!window.__board || !window.__aiCore) return;
    mounted = true;
    board = window.__board;
    try { await board.ready; } catch (_) { mounted = false; return; }
    core = window.__aiCore;
    reportView = window.createReportView({esc, render: renderView, modal: ensureModal, toast, board, tableFingerprint, fmtMoney,
      canResume:r=>!r.runId && !state.running && r.source==="builtin_ai" && r.scopeKey===currentCacheKey() && sameAnalysisVersion(r),
      providerLabel: id => PROVIDERS.find(p => p.id === id)?.name.split("（")[0] || id,
      liveProduct: key => workbench ? workbench.rows().find(d => d.productKey === key) : null});

    workbench=window.createWorkbench({board,state,reportView,modal:ensureModal,render:renderView,esc,fmtMoney,toast,permission:ensureHostPermission,preset:activePreset,scopeKey:currentCacheKey,providers:PROVIDERS});
    injectStyles();
    var tab = $("tabAi");
    if (tab) tab.classList.remove("hidden");

    await loadProfile();
    recomputeDigests();
    try {
      await reportView.refresh();
      const snapshot = reportSnapshot();
      for (const [key, old] of Object.entries(state.cacheMap)) {
        if (Array.isArray(old?.items) && old.source !== "local") await reportView.save(window.__reports.freeze({...old,scopeKey:key},snapshot));
      }
      libraryReady = true;
    } catch (error) { toast("报告库暂时无法打开：" + error.message, "err"); }
    var [aiR, brR] = await Promise.all([send("ai:getCfg"), send("bridge:getCfg")]);
    if (aiR && aiR.ok) state.aiCfg = aiR.cfg;
    if (brR && brR.ok) state.bridgeCfg = brR.cfg;

    await workbench.init();
    bindEvents();
    renderView();
    if (board.getRows().length) scheduleBridgePush("restore");

    /* 初次探测本地 Bridge 状态；如开启自动轮询则温和巡检 */
    setTimeout(function () { pollBridge(false); }, 1500);
    setInterval(function () {
      if (document.visibilityState === "visible" && state.bridgeCfg && state.bridgeCfg.enabled) {
        pollBridge(false);
      }
    }, Math.max(8, Number(state.bridgeCfg && state.bridgeCfg.pollSec) || 12) * 1000);
  }

  /* app.js 是异步启动的，等待 window.__board 与 __aiCore 都挂好 */
  window.addEventListener("board:ready", boot);
  (function waitReady() {
    if (window.__board && window.__aiCore) boot();
    else setTimeout(waitReady, 120);
  })();
})();
