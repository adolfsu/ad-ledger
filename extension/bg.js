/* 云同步后台（Service Worker）
 * 职责：坚果云 WebDAV 读写 + 与本地数据做「记录级合并」，不做任何界面。
 *
 * 同步模型（为什么不是简单的整份覆盖）：
 *   1. 远端只有一个 JSON 文件，写入是整份上传（几十~几百 KB），省心；
 *   2. 未变更时不下载：GET 带 If-None-Match，服务端回 304，不消耗流量；
 *   3. 变更时不盲覆盖：先拉远端、按记录 id 合并、再写回本机并上传，冲突不会丢数据；
 *   4. 删除靠墓碑（tombstone）：本机少了哪条记录就记一条墓碑并同步出去，
 *      否则「另一台设备一合并，删掉的记录又回来了」；
 *   5. 上传用 If-Match: ETag 做乐观锁，被别的设备抢先写入（412）就重来一轮。
 *
 * 触发方式：只在用户点「立即同步」时执行。页面打开、数据改动、定时任务都不会联网。
 */
"use strict";

const CFG_KEY = "adledger_sync_cfg_v1";
const META_KEY = "adledger_sync_meta_v1";
const TAB_KEY = "adledger_sync_tab_v1";
const K = {
  recs: "adlog_records_v2",
  shops: "adlog_shops_v1",
  imgs: "adlog_linkimgs_v1",
  prefs: "plb_prefs_v1",
  aiProfile: "adlog_ai_profile_v1"
};
const AI_CFG_KEY = "adledger_ai_cfg_v1";
const BRIDGE_CFG_KEY = "adledger_bridge_cfg_v1";
const BRIDGE_PENDING_KEY = "adledger_bridge_pending_v1";
const BRIDGE_ALARM = "adledger-bridge-retry";
const AI_DEF = {
  provider: "deepseek",
  baseUrl: "https://api.deepseek.com/v1",
  apiKey: "",
  model: "deepseek-chat",
  batchSize: 15,
  temperature: 0.2,
  maskShop: false,
  timeoutSec: 90
};
const BRIDGE_DEF = {
  enabled: true,
  url: "http://127.0.0.1:3847",
  token: "",
  autoPush: true,
  pollSec: 10
};
const TOMB_TTL = 90 * 864e5;
/* 聚水潭导出文件监听：只认这些域名下载的 Excel / CSV */
const JX_KEY = "adledger_jx_pending_v1";
const JX_HOST = /^https?:\/\/([^/]+\.)?(erp321\.com|jushuitan\.com)(\/|:|$)/i;
const JX_EXT = /\.(xlsx|xlsm|csv)$/i;
const DEF = {
  base: "https://dav.jianguoyun.com/dav/",
  user: "",
  pass: "",
  path: "AdLedger/adledger-data.json",
  enc: false,
  encPass: ""
};

/* ---------------- 基础工具 ---------------- */
const sget = async (k) => (await chrome.storage.local.get(k))[k];
const sset = (obj) => chrome.storage.local.set(obj);

function b64(buf) {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64str(str) {
  return b64(new TextEncoder().encode(str));
}
/* 稳定序列化：对象键排序后比较，避免顺序不同被误判成“有变化” */
function stable(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  const keys = Object.keys(v).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
}
const same = (a, b) => stable(a) === stable(b);
/* 记录是数组且合并后会重排，比较时要去掉顺序影响，否则会被误判成「有改动」 */
const byId = (arr) => (arr || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
const sameRecs = (a, b) => stable(byId(a)) === stable(byId(b));

/* ---------------- 配置 / 状态 ---------------- */
async function getCfg() {
  const saved = (await sget(CFG_KEY)) || {};
  const cfg = Object.assign({}, DEF, saved);
  if (cfg.base && !/\/$/.test(cfg.base)) cfg.base += "/";
  return cfg;
}
async function getMeta() {
  return (await sget(META_KEY)) || {};
}
function publicCfg(cfg) {
  return {
    base: cfg.base,
    user: cfg.user,
    path: cfg.path,
    enc: cfg.enc,
    hasPass: !!cfg.pass,
    hasEncPass: !!cfg.encPass
  };
}
async function patchMeta(patch) {
  const meta = await getMeta();
  const next = Object.assign({}, meta, patch);
  await sset({ [META_KEY]: next });
  return next;
}

/* ---------------- 加密（可选） ---------------- */
async function deriveKey(pass, saltU8) {
  const base = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: saltU8, iterations: 120000, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}
async function encryptJSON(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(obj))
  );
  return { app: "ads-change-log-enc", v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}
async function decryptJSON(obj, pass) {
  const key = await deriveKey(pass, unb64(obj.salt));
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(obj.iv) }, key, unb64(obj.ct)
  );
  return JSON.parse(new TextDecoder().decode(pt));
}

/* ---------------- WebDAV ---------------- */
function url(cfg, p) {
  let base = String(cfg.base || DEF.base).trim();
  if (!/\/$/.test(base)) base += "/";
  const parts = String(p || "").split("/").filter(Boolean);
  return base + parts.map(encodeURIComponent).join("/");
}
async function dav(cfg, method, p, opt) {
  opt = opt || {};
  const headers = Object.assign({}, opt.headers || {});
  if (cfg.user) headers["Authorization"] = "Basic " + b64str(cfg.user + ":" + cfg.pass);
  return fetch(url(cfg, p), {
    method,
    headers,
    body: opt.body,
    cache: "no-store",
    credentials: "omit"
  });
}
async function ensureDirs(cfg) {
  const dirs = String(cfg.path || "").split("/").slice(0, -1).filter(Boolean);
  let cur = "";
  for (const d of dirs) {
    cur = cur ? cur + "/" + d : d;
    const r = await dav(cfg, "MKCOL", cur);
    if (r.status === 401 || r.status === 403) throw new Error("账号或应用密码不正确（" + r.status + "）");
    if (r.status >= 400 && ![405, 409].includes(r.status)) {
      throw new Error("创建远端目录失败：/" + cur + " → HTTP " + r.status);
    }
  }
}
async function fetchRemote(cfg, meta) {
  const headers = {};
  const cached = meta?.resource === url(cfg,cfg.path) && meta.etag && typeof meta.remoteEnc === "boolean";
  if (cached) headers["If-None-Match"] = meta.etag;
  const r = await dav(cfg, "GET", cfg.path, { headers });
  if (r.status === 304) {
    if (!cached) throw new Error("远端未提供可核对的文件版本，请重试");
    return { status: "same", etag: meta.etag, enc: meta.remoteEnc };
  }
  /* 404 = 文件不存在；409 = 父目录不存在。首次同步时两者都当作「远端还没有」 */
  if (r.status === 404 || r.status === 409) return { status: "missing" };
  if (r.status === 401 || r.status === 403) throw new Error("账号或应用密码不正确（" + r.status + "）");
  if (!r.ok) throw new Error("读取远端文件失败 HTTP " + r.status);
  const text = (await r.text()).trim();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (_) {
      throw new Error("远端文件不是合法 JSON，可能不是本应用生成的同步文件");
    }
  }
  if (data && data.app === "ads-change-log-enc") {
    if (!cfg.encPass) throw new Error("远端文件已加密，请先在上方填写加密口令");
    try {
      data = await decryptJSON(data, cfg.encPass);
    } catch (_) {
      throw new Error("加密口令不对，无法解密远端文件");
    }
    return { status: "ok", data, etag: r.headers.get("ETag") || "", enc: true };
  }
  if (data && data.app && data.app !== "ads-change-log") {
    throw new Error("远端文件格式不对（app=" + data.app + "），已停止以免覆盖");
  }
  return { status: "ok", data, etag: r.headers.get("ETag") || "", enc: false };
}
async function putRemote(cfg, data, etag, remoteEnc, create) {
  /* 远端已经是加密的，就不能被未开加密的设备写成明文（避免悄悄降级） */
  const useEnc = !!cfg.enc || !!remoteEnc;
  let body;
  if (useEnc) {
    if (!cfg.encPass) throw new Error("远端文件是加密的，请填写加密口令后再同步");
    body = JSON.stringify(await encryptJSON(data, cfg.encPass));
  } else {
    body = JSON.stringify(data);
  }
  const headers = { "Content-Type": "application/json; charset=utf-8" };
  if (etag) headers["If-Match"] = etag;
  else if (create) headers["If-None-Match"] = "*";
  const r = await dav(cfg, "PUT", cfg.path, { headers, body });
  if (r.status === 412) return { conflict: true };
  if (r.status === 409) return { ok: false, status: 409 };
  if (r.status === 401 || r.status === 403) throw new Error("账号或应用密码不正确（" + r.status + "）");
  if (!r.ok) throw new Error("写入远端失败 HTTP " + r.status);
  return { ok: true, etag: r.headers.get("ETag") || "" };
}

/* ---------------- 本地数据 ---------------- */
async function readLocal() {
  const kv = await chrome.storage.local.get([K.recs, K.shops, K.imgs, K.prefs, K.aiProfile]);
  const pj = (s, def) => {
    try {
      const v = JSON.parse(s || "");
      return v && typeof v === "object" ? v : def;
    } catch (_) { return def; }
  };
  const recs = JSON.parse(kv[K.recs] || "[]");
  if(!Array.isArray(recs)) throw new Error("本机台账格式异常，请检查备份后重试");
  return {
    records: recs,
    shops: pj(kv[K.shops], {}),
    imgs: pj(kv[K.imgs], {}),
    prefs: pj(kv[K.prefs], {}),
    aiProfile: pj(kv[K.aiProfile], null)
  };
}
const recStamp = (r) =>
  Date.parse(r.updatedAt || r.createdAt || r.time || "") || 0;

/* AI 档案（预设分析方案 + 个人操盘习惯本 + 纠偏反馈）记录级合并，兼容不含此字段的旧云端文件 */
function mergeAiProfile(localP, remoteP) {
  const hasL = localP && typeof localP === "object";
  const hasR = remoteP && typeof remoteP === "object";
  if (!hasL && !hasR) return null;
  if (!hasR) return localP;
  if (!hasL) return remoteP;

  const mergeTomb = (a, b) => {
    const out = Object.assign({}, a || {});
    for (const id in (b || {})) out[id] = Math.max(out[id] || 0, b[id] || 0);
    return out;
  };
  const delPresets = mergeTomb(localP.deletedPresetIds, remoteP.deletedPresetIds);
  const delHabits = mergeTomb(localP.deletedHabitIds, remoteP.deletedHabitIds);
  const stampOf = (o) => {
    if (!o) return 0;
    if (typeof o.updatedAt === "number") return o.updatedAt;
    return Date.parse(o.updatedAt || o.createdAt || "") || 0;
  };

  const pMap = new Map();
  const putPreset = (p) => {
    if (!p || !p.id) return;
    const id = String(p.id);
    const ts = stampOf(p);
    if (delPresets[id] && delPresets[id] >= ts) return;
    const old = pMap.get(id);
    if (!old || ts >= stampOf(old)) pMap.set(id, p);
  };
  (Array.isArray(remoteP.presets) ? remoteP.presets : []).forEach(putPreset);
  (Array.isArray(localP.presets) ? localP.presets : []).forEach(putPreset);
  const presets = Array.from(pMap.values());

  const hMap = new Map();
  const putHabit = (h) => {
    if (!h || !h.id || !h.text) return;
    const id = String(h.id);
    const ts = stampOf(h);
    if (delHabits[id] && delHabits[id] >= ts) return;
    const old = hMap.get(id);
    if (!old || ts >= stampOf(old)) hMap.set(id, h);
  };
  (Array.isArray(remoteP.habits) ? remoteP.habits : []).forEach(putHabit);
  (Array.isArray(localP.habits) ? localP.habits : []).forEach(putHabit);
  const habits = Array.from(hMap.values());

  const fMap = new Map();
  const putFb = (f) => {
    if (!f || !f.id) return;
    const id = String(f.id);
    const old = fMap.get(id);
    if (!old || (Number(f.at) || 0) >= (Number(old.at) || 0)) fMap.set(id, f);
  };
  (Array.isArray(remoteP.feedback) ? remoteP.feedback : []).forEach(putFb);
  (Array.isArray(localP.feedback) ? localP.feedback : []).forEach(putFb);
  const feedback = Array.from(fMap.values())
    .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
    .slice(0, 100);

  let activePresetId = localP.activePresetId || remoteP.activePresetId || "";
  if (presets.length && !presets.some((p) => p.id === activePresetId)) {
    activePresetId = presets[0].id;
  }

  return {
    v: Math.max(Number(localP.v) || 1, Number(remoteP.v) || 1),
    updatedAt: Math.max(Number(localP.updatedAt) || 0, Number(remoteP.updatedAt) || 0),
    activePresetId,
    presets,
    habits,
    feedback,
    deletedPresetIds: pruneTomb(delPresets),
    deletedHabitIds: pruneTomb(delHabits)
  };
}

/* ---------------- 合并 ---------------- */
function mergeData(local, remote, meta) {
  remote = remote || {};
  const now = Date.now();

  /* 墓碑：本机删掉的记录要能“删得掉”，否则别的设备一合并就复活 */
  const tomb = Object.assign({}, meta.tombstones || {});
  for (const id in (remote.tombstones || {})) {
    tomb[id] = Math.max(tomb[id] || 0, remote.tombstones[id] || 0);
  }
  const known = new Set(meta.knownIds || []);
  const curIds = new Set((local.records || []).map((r) => String(r.id)));
  let tombAdded = 0;
  for (const id of known) {
    if (!curIds.has(id) && !tomb[id]) { tomb[id] = now; tombAdded++; }
  }
  const alive = (r) => {
    const t = tomb[String(r.id)];
    return !t || recStamp(r) > t;
  };

  const map = new Map();
  const put = (r) => {
    if (!r || !r.id || !alive(r)) return;
    const id = String(r.id);
    const old = map.get(id);
    if (!old || recStamp(r) >= recStamp(old)) map.set(id, r);
  };
  (Array.isArray(remote.records) ? remote.records : []).forEach(put);
  (local.records || []).forEach(put);

  const records = Array.from(map.values()).sort((a, b) => {
    const t = String(b.time || "").localeCompare(String(a.time || ""));
    return t !== 0 ? t : String(b.id).localeCompare(String(a.id));
  });

  const shops = {};
  [remote.shops, local.shops].forEach((src) => {
    if (!src || typeof src !== "object") return;
    for (const p of Object.keys(src)) {
      if (!Array.isArray(src[p])) continue;
      if (!shops[p]) shops[p] = [];
      for (const s of src[p]) if (s && shops[p].indexOf(s) < 0) shops[p].push(s);
    }
  });

  /* 图片：链接图以本机为准（远端多出来的补进来，本机有的不覆盖）
     远端文件名是 linkImgs（沿用备份格式 v3），兼容一下不同写法 */
  const remoteImgs = remote.linkImgs || remote.imgs || {};
  const imgs = Object.assign({}, remoteImgs, local.imgs || {});

  /* 偏好：设备各自的界面偏好不互相覆盖，本机为空时才用远端的 */
  const prefs = Object.keys(local.prefs || {}).length ? local.prefs : (remote.prefs || {});

  /* AI 分析预设与个人操盘习惯本：按条目合并，兼容不含此字段的旧云端文件 */
  const aiProfile = mergeAiProfile(local.aiProfile, remote.aiProfile);

  return { records, shops, imgs, prefs, aiProfile, tombstones: tomb, tombAdded };
}

function pruneTomb(tomb) {
  const now = Date.now();
  const out = {};
  for (const id in tomb) if (now - (tomb[id] || 0) < TOMB_TTL) out[id] = tomb[id];
  return out;
}

/* ---------------- 主流程 ---------------- */
let running = null;

const dataHash = (d) => stable({ r: byId(d.records), s: d.shops, i: d.imgs, p: d.prefs, ap: d.aiProfile || null });

async function mergeToLocal(remote, meta) {
  return navigator.locks.request("adlog-ledger", async () => {
    const local = await readLocal(), merged = mergeData(local, remote, meta), patch = {};
    if (!sameRecs(local.records, merged.records)) patch[K.recs] = JSON.stringify(merged.records);
    const done = new Set(merged.records.filter(r=>r.planId).map(r=>String(r.planId)));
    if (done.size) {
      const key="adlog_plans_v1", plans=JSON.parse(await sget(key)||"[]");
      const pending=plans.filter(p=>!done.has(String(p.id)));
      if (pending.length!==plans.length) patch[key]=JSON.stringify(pending);
    }
    for (const k of ["shops","imgs","prefs","aiProfile"]) {
      if (merged[k] && !same(local[k],merged[k])) patch[K[k]]=JSON.stringify(merged[k]);
    }
    const changed=Object.keys(patch).length>0;
    if (changed) {
      await sset(patch);
      chrome.runtime.sendMessage({type:"sync:applied",count:merged.records.length}).catch(()=>{});
    }
    return {local,merged,changed};
  });
}

async function syncNow() {
  if (running) return running;
  running = (async () => {
    const cfg = await getCfg();
    if (!cfg.user || !cfg.pass) {
      return { ok: false, code: "nocfg", msg: "还没填同步账号" };
    }
    const savedMeta = await getMeta();
    const meta = savedMeta.resource && savedMeta.resource!==url(cfg,cfg.path) ? {deviceId:savedMeta.deviceId} : savedMeta;

    let remote = null, etag = "", remoteEnc = false, got304 = false, create = false;
    try {
      const fr = await fetchRemote(cfg, meta);
      if (fr.status === "ok") { remote = fr.data; etag = fr.etag; remoteEnc = !!fr.enc; }
      else if (fr.status === "same") { got304 = true; etag = fr.etag; remoteEnc = fr.enc; }
      else if (fr.status === "missing") create = true;
    } catch (e) {
      await patchMeta({ error: e.message, lastTryAt: Date.now() });
      return { ok: false, code: "net", msg: e.message };
    }

    /* 远端没变（304）+ 本机也没变 + 上次没有失败的推送 → 什么都不做，省一次上传 */
    const applied=await mergeToLocal(remote,meta), merged=applied.merged, hash=dataHash(applied.local);
    let localChanged=applied.changed;
    if (got304 && !localChanged && meta.etag && meta.localHash === hash && (!cfg.enc || remoteEnc)) {
      const m2 = await patchMeta({ lastAt: Date.now(), lastCheckAt: Date.now(), error: "" });
      return { ok: true, code: "same", changed: false, msg: "已是最新", meta: m2 };
    }

    const build = (m) => ({
      app: "ads-change-log",
      version: 3,
      syncFormat: 2,
      exportedAt: new Date().toISOString(),
      device: meta.deviceId || "",
      shops: m.shops,
      records: m.records,
      linkImgs: m.imgs,
      prefs: m.prefs,
      aiProfile: m.aiProfile || null,
      tombstones: pruneTomb(m.tombstones)
    });

    let data = merged;
    let payload = build(merged);
    const firstSync = !remote && !got304;
    /* 304 时拿不到远端内容，但远端就等于上次合并的结果：只有本机指纹变了才需要上传，
       否则每次同步都会白传一遍（也白耗一次请求） */
    const needPush = got304
      ? (meta.localHash !== hash || localChanged || (cfg.enc && !remoteEnc))
      : (firstSync ||
         localChanged || (cfg.enc && !remoteEnc) ||
         !sameRecs(remote.records || [], merged.records) ||
         !same(remote.shops || {}, merged.shops) ||
         !same(remote.linkImgs || remote.imgs || {}, merged.imgs) ||
         !same(remote.aiProfile || null, merged.aiProfile || null));

    let pushed = false, newEtag = etag;
    if (needPush) {
      const deviceId = await ensureDevice();
      payload.device = deviceId;
      try {
        let res = await pushSafely(cfg, payload, etag, meta, remoteEnc, create);
        if (res.conflict) {
          /* 别的设备刚写过：重拉、重合并、再写一次 */
          const again = await fetchRemote(cfg, {});
          if (again.status !== "ok") throw new Error("远端持续被占用，请稍后再试");
          remoteEnc = !!again.enc;
          const second = await mergeToLocal(again.data,meta);
          localChanged ||= second.changed;
          data = second.merged;
          payload = build(data);
          payload.device = deviceId;
          res = await pushSafely(cfg, payload, again.etag, meta, remoteEnc);
          if (res.conflict) throw new Error("远端持续被占用，请稍后再试");
        }
        if(!res.ok) throw new Error("远端写入未确认，请重试");
        newEtag = res.etag || "";
        pushed = true;
      } catch (e) {
        await patchMeta({ error: e.message, lastTryAt: Date.now() });
        return { ok: false, code: "net", msg: e.message, changed: localChanged };
      }
    }

    const nextMeta = await patchMeta({
      etag: newEtag,
      resource: url(cfg,cfg.path),
      remoteEnc: pushed ? !!cfg.enc || remoteEnc : remoteEnc,
      deviceId: payload.device || meta.deviceId,
      knownIds: data.records.map((r) => String(r.id)),
      tombstones: pruneTomb(data.tombstones),
      lastAt: Date.now(),
      lastCheckAt: Date.now(),
      error: "",
      count: data.records.length,
      localHash: dataHash(data)
    });
    return {
      ok: true,
      changed: localChanged,
      pushed,
      count: data.records.length,
      msg: firstSync ? "已上传（首次同步）"
        : (localChanged ? "已合并云端更新" : (pushed ? "已上传" : "已是最新")),
      meta: nextMeta
    };
  })();
  try { return await running; } finally { running = null; }
}

/* 目录只在第一次或 409 时创建，其余时候直接 PUT，省请求配额 */
async function pushSafely(cfg, payload, etag, meta, remoteEnc, create) {
  const dirKey = cfg.base + "|" + cfg.path;
  if (meta.dirsReady !== dirKey) {
    await ensureDirs(cfg);
    await patchMeta({ dirsReady: dirKey });
  }
  let res = await putRemote(cfg, payload, etag, remoteEnc, create);
  if (res.conflict || res.ok) return res;
  if (res.status === 409) {
    await ensureDirs(cfg);
    return putRemote(cfg, payload, etag, remoteEnc, create);
  }
  return res;
}

async function ensureDevice() {
  const meta = await getMeta();
  if (meta.deviceId) return meta.deviceId;
  const id = "dev_" + Math.random().toString(36).slice(2, 10);
  await patchMeta({ deviceId: id });
  return id;
}

/* ---------------- 聚水潭接口直连（一键抓取） ----------------
 * 流程：找到/打开一个已登录的利润报表页 → 让页面脚本替我们发请求
 *   GetShopDrop（店铺清单） / GetPFSkuV3List（行数） / ExprotPfSkuV3PfNew（拿下载地址）
 *   → 后台把文件下载下来 → 存成 base64 交给看板页面解析导入。
 * 全部走接口，不模拟页面点击；页面只是「带 Cookie 的请求通道」。
 */
const JST_TMP = "adledger_jst_file_v1";
const JST_DIAG_KEY = JST_TMP + ":diagnostic";
const JST_DIAG_CAPTURE_KEY = JST_TMP + ":diagnosticCaptureNext";
const JST_REPORT_URL = "https://ss.erp321.com/profit-report/goods-profit";
const jstWait = (ms) => new Promise((r) => setTimeout(r, ms));

/* 取消：页面点「取消」时置位，抓取流程在每个可中断点检查一次就抛错退出。
 * 这样按钮、进度胶囊、后台循环三边同时收口，不会出现「界面关了后台还在跑」。 */
let jstActiveTask = null;
function jstTrace(task, stage, details = {}) {
  if (!task?.diagnostic) return;
  task.diagnostic.events.push({
    stage,
    at: Date.now(),
    runElapsedMs: Math.round(performance.now() - task.startedClock),
    ...details
  });
}
function jstErrorDetail(error) {
  const message=String(error?.message || error || "未知错误");
  if(error?.canceled || /已取消/.test(message)) return "已取消";
  if(error?.timeout || /超时|超过\s*\d+\s*秒/.test(message)) return "请求超时";
  const http=message.match(/HTTP\s*(\d{3})/i);
  if(http) return "HTTP "+http[1];
  const page=message.match(/第\s*(\d+)\s*页/);
  const counts=message.match(/应有\s*(\d+)\s*行.{0,12}实际\s*(\d+)\s*行/);
  if(page&&counts) return `第 ${page[1]} 页行数校验失败，应有 ${counts[1]} 行，实际 ${counts[2]} 行`;
  if(/JSON|不是合法格式/.test(message)) return "响应格式异常";
  if(/页面没有响应|content script/i.test(message)) return "聚水潭页面脚本无响应";
  if(/认证失败|未登录|权限/.test(message)) return "聚水潭认证或权限失败";
  if(/文件|导出|下载/.test(message)) return "导出文件未取回";
  return "请求或数据校验失败";
}
async function jstPersistDiagnostic(task) {
  if (!task?.diagnostic) return;
  task.diagnostic.finishedAt = Date.now();
  task.diagnostic.totalElapsedMs = Math.round(performance.now() - task.startedClock);
  await chrome.storage.local.set({[JST_DIAG_KEY]:task.diagnostic});
}
async function jstFinishDiagnostic(runId, result) {
  const diagnostic = await sget(JST_DIAG_KEY);
  if (!diagnostic || diagnostic.runId !== runId) return {ok:false};
  diagnostic.import = {
    outcome: result.outcome,
    elapsedMs: Number.isFinite(result.elapsedMs) ? result.elapsedMs : null,
    stagedReadElapsedMs: Number.isFinite(result.stagedReadElapsedMs) ? result.stagedReadElapsedMs : null,
    decodeElapsedMs: Number.isFinite(result.decodeElapsedMs) ? result.decodeElapsedMs : null,
    importElapsedMs: Number.isFinite(result.importElapsedMs) ? result.importElapsedMs : null,
    error: result.error ? jstErrorDetail(result.error) : ""
  };
  diagnostic.import.at = Date.now();
  await chrome.storage.local.set({[JST_DIAG_KEY]:diagnostic});

  if (await sget(JST_DIAG_CAPTURE_KEY) === false) return {ok:true,downloaded:false};
  const stamp = new Date(diagnostic.startedAt).toISOString().replace(/[-:]/g, "").replace(/T/, "-").slice(0, 15);
  const url = "data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(diagnostic, null, 2));
  await chrome.downloads.download({url,filename:`JST-Diagnostics/jst-run-${stamp}.json`,saveAs:false});
  await chrome.storage.local.set({[JST_DIAG_CAPTURE_KEY]:false});
  diagnostic.diagnosticFile = `JST-Diagnostics/jst-run-${stamp}.json`;
  await chrome.storage.local.set({[JST_DIAG_KEY]:diagnostic});
  return {ok:true,downloaded:true};
}
function jstTick(task) {
  if (task?.canceled || (task && jstActiveTask !== task)) {
    const e = new Error("已取消"); e.canceled = true; throw e;
  }
}
function jstCancelTask(task) {
  if (!task || task.canceled) return;
  task.canceled = true;
  jstTrace(task,"已请求取消");
  task.controller.abort();
  if (task.tabId != null) {
    try { chrome.tabs.sendMessage(task.tabId, {type:"jst:cancel",runId:task.id}).catch(() => {}); } catch (_) {}
    if (task.createdTab) { try { chrome.tabs.remove(task.tabId).catch(() => {}); } catch (_) {} }
  }
}
async function jstTimed(task, timeoutMs, action) {
  jstTick(task);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  task?.controller.signal.addEventListener("abort", cancel, {once:true});
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const error = new Error(`聚水潭请求超过 ${Math.round(timeoutMs/1000)} 秒仍未响应`);
      error.timeout = true;
      reject(error);
    }, timeoutMs);
  });
  const canceled = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => {
      if (task?.canceled) {
        const error = new Error("已取消"); error.canceled = true; reject(error);
      }
    }, {once:true});
  });
  try {
    const pending = Promise.resolve().then(() => action(controller.signal));
    return await Promise.race([pending, timeout, canceled]);
  } finally {
    clearTimeout(timer);
    task?.controller.signal.removeEventListener("abort", cancel);
  }
}

/* done/total 可选：知道总页数时页面用它画确定进度条，不知道就转不确定动画 */
function jstStep(text, done, total, rows, task) {
  try {
    const msg = { type: "jst:progress", text: text };
    if (done != null) msg.done = done;
    if (total != null) msg.total = total;
    if (rows != null) msg.rows = rows;
    if (task) msg.runId = task.id;
    const p = chrome.runtime.sendMessage(msg);
    if (p && p.catch) p.catch(() => {});
  } catch (_) {}
}

/* 优先复用已打开的报表页，没有就后台开一个（用户看不到切页），用完关掉 */
async function jstEnsureTab(task) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: "https://ss.erp321.com/*" }); } catch (_) {}
  if (tabs && tabs.length) {
    jstTick(task);
    if (task) task.tabId = tabs[0].id;
    return { id: tabs[0].id, created: false };
  }

  jstStep("打开聚水潭利润报表页…", null, null, null, task);
  const t = await chrome.tabs.create({ url: JST_REPORT_URL, active: false });
  if (task) { task.tabId = t.id; task.createdTab = true; }
  for (let i = 0; i < 60; i++) {
    await jstWait(500);
    jstTick(task);
    let cur = null;
    try { cur = await chrome.tabs.get(t.id); } catch (_) { break; }
    if (cur && cur.status === "complete") break;
  }
  await jstWait(1500);   /* 再给页面的框架脚本和登录态一点时间 */
  jstTick(task);
  return { id: t.id, created: true };
}

/* 老版本扩展升级后，已经开着的页面没有注入新的内容脚本，主动补一次 */
async function jstEnsureScript(tabId, task) {
  try {
    if (chrome.scripting && chrome.scripting.executeScript) {
      const [version] = await chrome.scripting.executeScript({target:{tabId},func:() => window.__adledgerJst || ""});
      if (version?.result !== "3.2") {
        await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ["jst.js"] });
      }
    }
  } catch (_) {}
  jstTick(task);
}

async function jstCall(tabId, path, data, page, task) {
  let last = null;
  for (let i = 0; i < 14; i++) {
    jstTick(task);
    try {
      const r = await jstTimed(task, 35000, () => chrome.tabs.sendMessage(tabId, { type: "jst:api", path: path, data: data, page: page, runId:task?.id }));
      jstTick(task);
      if (r) return r;
    } catch (e) {
      if (e.canceled || e.timeout) throw e;
      last = e;
    }
    jstTick(task);
    await jstWait(500);
  }
  throw new Error("聚水潭页面没有响应" + (last ? "：" + last.message : "") + "，请打开该页面刷新后重试");
}

/* 大文件转 base64：分块拼，避免 String.fromCharCode 爆栈 */
function jstB64(u8) {
  let s = "";
  const CH = 8192;
  for (let i = 0; i < u8.length; i += CH) {
    s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + CH, u8.length)));
  }
  return btoa(s);
}

/* 打开后台标签页可能要等十几秒，MV3 的 worker 空闲 30 秒会被回收，这里定期碰一下 API 续命 */
function jstKeepAlive() {
  const t = setInterval(() => {
    try {
      const p = chrome.runtime.getPlatformInfo && chrome.runtime.getPlatformInfo();
      if (p && p.catch) p.catch(() => {});
    } catch (_) {}
  }, 20000);
  return () => clearInterval(t);
}

/* ---------------- 兜底的取数方式：分页查，自己拼表 ----------------
 * 导出接口能生成文件但取不回来时（跨域 / 文件生成慢 / 下载服务抽风），
 * 这条路径完全不碰文件：用同一个查询接口翻页拿数据，按 fldHeads 的中文列名拼成二维表。
 * 数据行字段名不确定（list / rows / items 都可能），所以按「元素里含有多少个列字段」自适应挑数组。
 */
function jstCell(v) {
  if (v == null) return "";
  const t = typeof v;
  if (t === "number" || t === "string" || t === "boolean") return v;
  try { return JSON.stringify(v); } catch (_) { return String(v); }
}

function jstPickList(data, flds) {
  let best = null, score = 0;
  Object.keys(data).forEach((k) => {
    if (k === "fldHeads") return;
    const v = data[k];
    if (!Array.isArray(v) || !v.length) return;
    const it = v[0];
    if (!it || typeof it !== "object" || Array.isArray(it)) return;
    let hit = 0;
    for (const f of flds) if (f in it) hit++;
    if (hit > score) { score = hit; best = v; }
  });
  return score ? best : null;
}

async function jstPull(tabId, cond, expectedCount, task) {
  let count, pages, heads, flds;
  const pageSize = 100;
  jstTrace(task,"分页读取开始",{pageSize});
  async function readPage(n) {
    for (let attempt = 1; ; attempt++) {
      jstTick(task);
      const pageStarted = performance.now();
      try {
        const r = await jstCall(tabId, "OrderSku/GetPFSkuV3List", {isAds:false, condition:cond}, {currentPage:n, pageSize}, task);
        jstTick(task);
        if (!r?.ok) throw new Error(r?.msg || "查询失败");
        const d = r.json?.data || {}, pg = r.json?.page || {};
        if (n === 1) {
          count = Number(pg.count ?? expectedCount);
          pages = Number(pg.pages ?? Math.ceil(count/pageSize));
          if (!Number.isSafeInteger(count) || count <= 0 || pages !== Math.ceil(count/pageSize) ||
              (expectedCount != null && count !== Number(expectedCount))) throw new Error("报表总行数或总页数不一致");
          heads = (d.fldHeads || []).filter(h => h?.fld && !h.noShow);
          flds = heads.map(h => h.fld);
          if (!flds.length) throw new Error("缺少列定义");
        }
        if ((pg.currentPage != null && Number(pg.currentPage) !== n) || (pg.count != null && Number(pg.count) !== count) ||
            (pg.pages != null && Number(pg.pages) !== pages)) throw new Error("页码或总数已变化");
        const list = jstPickList(d,flds) || [];
        const size = Math.min(pageSize, count - (n-1)*pageSize);
        if (size !== list.length) throw new Error(`应有 ${size} 行，实际 ${list.length} 行`);
        const rows = list.map(it => flds.map(f => jstCell(it[f])));
        jstTrace(task,"分页读取完成",{page:n,rows:rows.length,attempts:attempt,requestElapsedMs:Math.round(performance.now()-pageStarted)});
        return rows;
      } catch (error) {
        if (error.canceled || error.timeout) throw error;
        if (attempt >= 3) {
          jstTrace(task,"分页读取失败",{page:n,attempts:attempt,requestElapsedMs:Math.round(performance.now()-pageStarted),error:jstErrorDetail(error)});
          throw Object.assign(new Error(`第 ${n} 页校验失败：${error.message}。当前报表已保留`),{incomplete:true});
        }
        await jstWait(attempt*200);
      }
    }
  }
  const first = await readPage(1);
  const rows = [heads.map(h => String(h.title || h.fld).replace(/\s+/g," ").trim()), ...first];
  for (let n = 2; n <= pages; n += 3) {
    const numbers = Array.from({length:Math.min(3,pages-n+1)},(_,i)=>n+i);
    jstTrace(task,"分页批次开始",{firstPage:n,lastPage:numbers.at(-1),rowsCollected:rows.length-1});
    const batch = await Promise.allSettled(numbers.map(readPage));
    jstTick(task);
    for (const page of batch) {
      if (page.status === "rejected") throw page.reason;
      rows.push(...page.value);
    }
    jstStep(`已取 ${rows.length-1} / ${count} 行`,numbers.at(-1),pages,rows.length-1,task);
    jstTrace(task,"分页批次完成",{firstPage:n,lastPage:numbers.at(-1),rowsCollected:rows.length-1});
  }
  if (rows.length-1 !== count) throw Object.assign(new Error("报表行数未对齐，当前报表已保留"),{incomplete:true});

  /* 表头可能重复（同名指标多次出现），加序号区分，避免导入时列对不上 */
  const seen = Object.create(null);
  for (let i = 0; i < rows[0].length; i++) {
    const h = rows[0][i] || ("列" + (i + 1));
    seen[h] = (seen[h] || 0) + 1;
    if (seen[h] > 1) rows[0][i] = h + "_" + seen[h];
  }
  return { rows: rows, count: count, pages: pages };
}

/* 下载地址偶尔带 HTML 转义或省略协议，直接 fetch 会 404 */
function jstNormUrl(u) {
  let s = String(u || "").trim().replace(/&amp;/g, "&");
  if (s.indexOf("//") === 0) s = "https:" + s;
  else if (s.charAt(0) === "/") s = "https://doc.erp321.com" + s;
  return s;
}

/* 导出地址拿到后要真正取回文件。
 *   ① 后台通道优先：请求带站点凭据，避免页面通道逐轮等待重试。
 *   ② 页面通道作为备用：部分账号或浏览器环境可能只允许页面请求。
 * 两边的失败原因都记下来，方便定位异常账号或接口行为。
 */
function jstU8FromB64(b64) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

async function jstGrabFilePage(tabId, url, task) {
  const started = performance.now();
  try {
    const r = await jstTimed(task, 125000, () => chrome.tabs.sendMessage(tabId, { type: "jst:file", url: url, runId:task?.id }));
    jstTick(task);
    if (r && r.ok && r.b64) {
      const result = { ok: true, u8: jstU8FromB64(r.b64), kind: r.kind, via: "page" };
      jstTrace(task,"页面取回导出文件完成",{elapsedMs:Math.round(performance.now()-started),kind:result.kind,bytes:result.u8.length});
      return result;
    }
    const msg=(r && r.msg) || "页面没有拿到文件";
    jstTrace(task,"页面取回导出文件失败",{elapsedMs:Math.round(performance.now()-started),error:jstErrorDetail(msg)});
    return { ok: false, msg };
  } catch (e) {
    jstTrace(task,"页面取回导出文件失败",{elapsedMs:Math.round(performance.now()-started),error:jstErrorDetail(e)});
    return { ok: false, msg: "页面没有响应：" + ((e && e.message) || e) };
  }
}

/* 和页面侧同一套判定：zip → xlsx，OLE → xls，文本 → csv */
function jstSniff(u8) {
  const n = Math.min(1024, u8.length);
  for (let i = 0; i < n - 3; i++) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x03 && u8[i + 3] === 0x04) return { kind: "xlsx", at: i };
  }
  if (u8.length > 4 && u8[0] === 0xd0 && u8[1] === 0xcf) return { kind: "xls", at: 0 };
  let t = "";
  try { t = new TextDecoder("utf-8").decode(u8.subarray(0, Math.min(4096, u8.length))); } catch (_) {}
  if (t) {
    if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
    const ctrl = (t.match(/[\u0000-\u0008\u000e-\u001f]/g) || []).length;
    if (ctrl <= 2 && (t.indexOf(",") >= 0 || t.indexOf("\t") >= 0 || /店铺|日期|商品|利润/.test(t))) return { kind: "csv", at: 0 };
  }
  return null;
}

/* 诊断用：前几十字节的 hex + 能读的文本，出问题时一眼看出拿到的是什么 */
function jstByteHead(u8) {
  const take = u8.subarray(0, Math.min(48, u8.length));
  let hex = "";
  for (let i = 0; i < take.length; i++) hex += (take[i] < 16 ? "0" : "") + take[i].toString(16);
  let txt = "";
  try { txt = new TextDecoder("utf-8").decode(u8.subarray(0, Math.min(200, u8.length))).replace(/\s+/g, " ").trim(); } catch (_) {}
  return hex + (txt ? " / " + txt.slice(0, 80) : "");
}

async function jstGrabFileBg(url, task) {
  let last = null;
  const started = performance.now();
  for (let i = 0; i < 4; i++) {
    jstTick(task);
    if (i) await jstWait(1200 * i);
    try {
      const result = await jstTimed(task, 30000, async signal => {
        const resp = await fetch(url, { credentials: "include", cache: "no-store", signal });
        return {resp, u8:new Uint8Array(await resp.arrayBuffer())};
      });
      const resp=result.resp, u8=result.u8;
      jstTick(task);
      const ct = (resp.headers.get("content-type") || "").split(";")[0];
      if (!u8.length) { last = "HTTP " + resp.status + " 内容为空（0 字节）"; continue; }
      const sn = jstSniff(u8);
      if (sn) {
        const result={ ok: true, u8: sn.at ? u8.subarray(sn.at) : u8, kind: sn.kind, via: "bg" };
        jstTrace(task,"后台取回导出文件完成",{attempts:i+1,elapsedMs:Math.round(performance.now()-started),kind:result.kind,bytes:result.u8.length});
        return result;
      }
      last = (resp.ok ? "" : "HTTP " + resp.status + " ") + (ct || "无 type") + "，前 48 字节 " + jstByteHead(u8);
      jstTrace(task,"后台取回导出文件未就绪",{attempt:i+1,httpStatus:resp.status,bytes:u8.length,contentType:ct});
    } catch (e) {
      last = "请求失败：" + ((e && e.message) || e);
      jstTrace(task,"后台取回导出文件请求失败",{attempt:i+1,error:jstErrorDetail(e)});
    }
  }
  jstTrace(task,"后台取回导出文件结束",{attempts:4,elapsedMs:Math.round(performance.now()-started)});
  return { ok: false, msg: last || "后台没有拿到文件" };
}

async function jstGrabFile(tabId, url, task) {
  const bg = await jstGrabFileBg(url, task);
  if (bg.ok) return bg;
  jstTick(task);
  jstTrace(task,"后台下载失败，改走页面通道",{error:jstErrorDetail(bg.msg)});
  jstStep("后台通道未取回文件，改用页面通道…", null, null, null, task);
  const page = await jstGrabFilePage(tabId, url, task);
  if (page.ok) return page;
  return { ok: false, msg: "下载失败（后台通道：" + bg.msg + "；页面通道：" + page.msg + "）" };
}

async function jstShops() {
  const stopAlive = jstKeepAlive();
  const got = await jstEnsureTab();
  try {
    await jstEnsureScript(got.id);
    jstStep("读取店铺清单…");
    const r = await jstCall(got.id, "Shop/GetShopDrop", { isCm: false, isContainDisabled: false });
    if (!r.ok) throw new Error(r.msg || "接口返回失败");
    const d = (r.json && r.json.data) || {};
    return { ok: true, shops: d.shopList || [], cats: d.categories || [] };
  } finally {
    stopAlive();
    if (got.created) { try { await chrome.tabs.remove(got.id); } catch (_) {} }
  }
}

async function jstRun(cond, task) {
  if (!cond || !Array.isArray(cond.shop) || !cond.shop.length) throw new Error("没有选择店铺");
  const stopAlive = jstKeepAlive();
  let got;
  try {
    jstTrace(task,"准备聚水潭标签页");
    got = await jstEnsureTab(task);
    jstTrace(task,got.created?"新建后台标签页完成":"复用已打开标签页完成",{createdTab:got.created});
    const scriptStarted=performance.now();
    await jstEnsureScript(got.id, task);
    jstTrace(task,"页面脚本就绪",{elapsedMs:Math.round(performance.now()-scriptStarted)});
    jstTick(task);

    jstStep("查询本次数据量…", null, null, null, task);
    const queryStarted=performance.now();
    const q = await jstCall(got.id, "OrderSku/GetPFSkuV3List", { isAds: false, condition: cond }, undefined, task);
    jstTick(task);
    if (!q.ok) throw new Error(q.msg || "查询失败");
    const count = (q.json && q.json.page && q.json.page.count) || 0;
    jstTrace(task,"报表行数查询完成",{elapsedMs:Math.round(performance.now()-queryStarted),rows:Number(count)||0});
    if (!count) throw new Error("这个条件下没有数据" + (cond.dateFld === "send_date" ? "（当前按发货时间统计，还没发货的订单不计入，可换更长的区间或改回支付时间）" : "") + "，换个时间范围或店铺试试");

    jstStep("已查到 " + count + " 行，正在生成导出文件…", null, null, null, task);
    const ec = Object.assign({}, cond, {
      isExport: true,
      showCsgTypes: ["last"],
      isExportCond: false,
      exportType: "pfsku3",
      dateOrderType: null,
      isShowProption: true,
      isShowNoFeeCsg: false
    });
    const exportStarted=performance.now();
    const ex = await jstCall(got.id, "AdaptiveExport/ExprotPfSkuV3PfNew", {
      exportCondition: JSON.stringify({ isAds: false, condition: ec }),
      lineCount: count
    }, undefined, task);
    jstTick(task);
    if (!ex.ok) throw new Error(ex.msg || "导出失败");
    const rawUrl = ex.json && ex.json.data && ex.json.data.url;
    if (!rawUrl) throw new Error("接口没有返回下载地址" + (ex.json && ex.json.msg ? "：" + ex.json.msg : ""));
    jstTrace(task,"服务端导出请求已返回地址",{elapsedMs:Math.round(performance.now()-exportStarted)});
    const url = jstNormUrl(rawUrl);

    jstStep("从后台读取导出文件…", null, null, null, task);
    jstTrace(task,"开始后台取回导出文件");
    const got2 = await jstGrabFile(got.id, url, task);
    jstTick(task);
    if (!got2.ok) {
      /* 文件取不回来就换一条路：直接分页查数据自己拼表，完全不依赖文件 */
      jstStep("文件取不回来，改为直接读取数据…", null, null, null, task);
      try {
        jstTrace(task,"导出文件不可用，切换分页取数");
        const pulled = await jstPull(got.id, cond, count, task);
        jstTick(task);
        const dd = new Date();
        const p2 = (n) => (n < 10 ? "0" : "") + n;
        const nm = "利润报表-" + dd.getFullYear() + p2(dd.getMonth() + 1) + p2(dd.getDate()) + "-" + p2(dd.getHours()) + p2(dd.getMinutes()) + ".csv";
        jstTick(task);
        await chrome.storage.local.set({ [task.tempKey]: { name: nm, rows: pulled.rows, count: pulled.count, at: Date.now(), kind: "rows", runId:task.id } });
        task.staged = true;
        jstTrace(task,"分页数据已暂存",{method:"paged_rows",rows:pulled.count,pages:pulled.pages});
        jstTick(task);
        return { ok: true, count: pulled.count, name: nm, size: 0, via: "pull", rows: true, note: got2.msg, runId:task.id };
      } catch (e2) {
        if (e2.incomplete || e2.canceled) throw e2;
        /* 两条路都断了：让浏览器自己下，文件落到下载目录，看板那边的下载监听会提示读取 */
        let kicked = false;
        try {
          jstTick(task);
          jstTrace(task,"启用浏览器下载兜底");
          const k = await jstTimed(task, 5000, () => chrome.tabs.sendMessage(got.id, { type: "jst:kick", url: url, runId:task.id }));
          kicked = !!(k && k.ok);
        } catch (_) {}
        const err = new Error(got2.msg + "；直接取数也失败：" + ((e2 && e2.message) || e2) + (kicked ? "。已改用浏览器下载，文件在下载目录，稍后点提示条读取" : ""));
        err.kicked = kicked;
        throw err;
      }
    }

    const u8 = got2.u8;
    const d = new Date();
    const pad = (n) => (n < 10 ? "0" : "") + n;
    const ext = got2.kind === "csv" ? ".csv" : got2.kind === "xls" ? ".xls" : ".xlsx";
    const name = "利润报表-" + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes()) + ext;
    jstTick(task);
    await chrome.storage.local.set({ [task.tempKey]: { name: name, b64: jstB64(u8), count: count, at: Date.now(), runId:task.id } });
    task.staged = true;
    jstTrace(task,"导出文件已暂存",{method:"export_file",rows:count,bytes:u8.length,via:got2.via,kind:got2.kind});
    jstTick(task);
    return { ok: true, count: count, name: name, size: u8.length, url: url, via: got2.via, runId:task.id };
  } finally {
    stopAlive();
    if (got?.created) { try { await chrome.tabs.remove(got.id); } catch (_) {} }
  }
}

/* ---------------- AI 通用接口代理（OpenAI 兼容协议） ----------------
 * 后台发请求彻底免跨域；API Key 仅存本机 chrome.storage.local，绝不进云同步。
 * 支持按 runId 中断（AbortController），点取消会立刻打断正在飞的请求。
 */
const aiControllers = new Map();

async function getAiCfg() {
  const saved = (await sget(AI_CFG_KEY)) || {};
  return Object.assign({}, AI_DEF, saved);
}
function maskKey(k) {
  const s = String(k || "").trim();
  if (!s) return "";
  if (s.length <= 8) return "••••";
  return s.slice(0, 4) + "…" + s.slice(-4);
}
function publicAiCfg(c) {
  return {
    provider: c.provider || "deepseek",
    baseUrl: c.baseUrl || "",
    model: c.model || "",
    batchSize: Number(c.batchSize) || 15,
    temperature: typeof c.temperature === "number" ? c.temperature : 0.2,
    maskShop: !!c.maskShop,
    timeoutSec: Number(c.timeoutSec) || 90,
    hasKey: !!c.apiKey,
    keyPreview: maskKey(c.apiKey)
  };
}
function normAiChatUrl(raw) {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) throw new Error("请先填写接口地址（Base URL）");
  if (!/^https?:\/\//i.test(s)) throw new Error("接口地址必须以 http:// 或 https:// 开头");
  if (/\/chat\/completions$/i.test(s)) return s;
  if (/\/(v\d+[a-z0-9.-]*|openai|compatible-mode\/v\d+|api\/v\d+|paas\/v\d+)$/i.test(s)) {
    return s + "/chat/completions";
  }
  return s + "/v1/chat/completions";
}
function isLocalLoopbackUrl(u) {
  try {
    const p = new URL(u);
    return (p.protocol === "http:" || p.protocol === "https:") &&
      (p.hostname === "127.0.0.1" || p.hostname === "localhost");
  } catch (_) {
    return false;
  }
}
function regAiCtrl(runId, ctrl) {
  const key = String(runId || "default");
  if (!aiControllers.has(key)) aiControllers.set(key, new Set());
  aiControllers.get(key).add(ctrl);
}
function unregAiCtrl(runId, ctrl) {
  const key = String(runId || "default");
  const set = aiControllers.get(key);
  if (set) {
    set.delete(ctrl);
    if (!set.size) aiControllers.delete(key);
  }
}
function abortAiRun(runId) {
  const keys = runId ? [String(runId)] : Array.from(aiControllers.keys());
  for (const k of keys) {
    const set = aiControllers.get(k);
    if (!set) continue;
    for (const c of set) { try { c.abort(); } catch (_) {} }
    aiControllers.delete(k);
  }
}
async function resolveAiCfg(input) {
  const cfg = await getAiCfg();
  if (input && typeof input === "object") {
    if (input.provider != null) cfg.provider = String(input.provider).trim();
    if (input.baseUrl != null) cfg.baseUrl = String(input.baseUrl).trim();
    if (input.model != null) cfg.model = String(input.model).trim();
    if (input.apiKey) cfg.apiKey = String(input.apiKey).trim();
    if (input.clearKey) cfg.apiKey = "";
    if (input.batchSize != null) cfg.batchSize = Math.max(5, Math.min(40, Number(input.batchSize) || 15));
    if (input.temperature != null) cfg.temperature = Math.max(0, Math.min(1.5, Number(input.temperature)));
    if (input.maskShop != null) cfg.maskShop = !!input.maskShop;
    if (input.timeoutSec != null) cfg.timeoutSec = Math.max(15, Math.min(300, Number(input.timeoutSec) || 90));
  }
  return cfg;
}
async function aiChatRequest(opt) {
  const cfg = await resolveAiCfg(opt && opt.cfg);
  const endpoint = normAiChatUrl(cfg.baseUrl);
  if (!cfg.model) throw new Error("请先填写模型名称（如 deepseek-chat）");
  if (!cfg.apiKey && cfg.provider !== "ollama" && !isLocalLoopbackUrl(endpoint)) {
    throw new Error("请先在「AI 设置」里填写 API Key");
  }
  const runId = (opt && opt.runId) || ("r_" + Date.now());
  const ctrl = new AbortController();
  regAiCtrl(runId, ctrl);
  const timeoutMs = (Number(opt && opt.timeoutSec) || Number(cfg.timeoutSec) || 90) * 1000;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  const headers = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers["Authorization"] = "Bearer " + cfg.apiKey;
  const bodyObj = {
    model: cfg.model,
    messages: (opt && opt.messages) || [],
    temperature: (opt && opt.temperature != null) ? opt.temperature : cfg.temperature
  };
  if (opt && opt.maxTokens) bodyObj.max_tokens = opt.maxTokens;
  if (opt && opt.jsonMode) bodyObj.response_format = { type: "json_object" };

  try {
    let resp = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyObj),
      signal: ctrl.signal,
      cache: "no-store",
      credentials: "omit"
    });
    /* 部分中转站或旧模型不支持 response_format=json_object，400 时自动去掉重发一次 */
    if (!resp.ok && resp.status === 400 && bodyObj.response_format) {
      const errTxt = await resp.text().catch(() => "");
      if (/response_format|json_object|unsupported/i.test(errTxt)) {
        delete bodyObj.response_format;
        resp = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(bodyObj),
          signal: ctrl.signal,
          cache: "no-store",
          credentials: "omit"
        });
      } else {
        throw new Error("请求参数被拒（HTTP 400）：" + errTxt.slice(0, 220));
      }
    }
    const text = await resp.text();
    if (!resp.ok) {
      let detail = text.slice(0, 220);
      try {
        const ej = JSON.parse(text);
        if (ej && ej.error && ej.error.message) detail = ej.error.message;
        else if (ej && ej.message) detail = ej.message;
      } catch (_) {}
      if (resp.status === 401 || resp.status === 403) throw new Error("API Key 认证失败（HTTP " + resp.status + "）：" + detail);
      if (resp.status === 404) throw new Error("接口地址或模型不存在（HTTP 404）：" + detail);
      if (resp.status === 429) throw new Error("请求限流或账户余额不足（HTTP 429）：" + detail);
      throw new Error("AI 接口返回异常（HTTP " + resp.status + "）：" + detail);
    }
    let json;
    try { json = JSON.parse(text); } catch (_) {
      throw new Error("AI 接口返回的不是合法 JSON（开头：" + text.slice(0, 120) + "）");
    }
    const choice = json && Array.isArray(json.choices) && json.choices[0];
    const msgObj = choice && choice.message;
    const content = msgObj && typeof msgObj.content === "string"
      ? msgObj.content
      : (msgObj && typeof msgObj.reasoning_content === "string" ? msgObj.reasoning_content : "");
    if (!content) throw new Error("AI 返回内容为空，请检查模型名是否正确");
    return {
      ok: true,
      content,
      usage: json.usage || null,
      model: json.model || cfg.model
    };
  } catch (e) {
    if (ctrl.signal.aborted) {
      if (timedOut) throw new Error("请求超时（超过 " + Math.round(timeoutMs / 1000) + " 秒），可调小「每批链接数」后重试");
      const err = new Error("已取消分析");
      err.canceled = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    unregAiCtrl(runId, ctrl);
  }
}

/* ---------------- 本地 Agent 接口通道（127.0.0.1 HTTP Bridge） ----------------
 * 严格限定本机回环地址，确保经营数据不会误发到外网。
 */
async function getBridgeCfg() {
  const saved = (await sget(BRIDGE_CFG_KEY)) || {};
  return Object.assign({}, BRIDGE_DEF, saved);
}
function normBridgeUrl(raw) {
  const s = String(raw || BRIDGE_DEF.url).trim().replace(/\/+$/, "");
  if (!isLocalLoopbackUrl(s)) {
    throw new Error("为保护经营数据安全，本地接口地址仅允许 http://127.0.0.1 或 http://localhost");
  }
  return s;
}
async function bridgeFetch(cfg, path, opt) {
  opt = opt || {};
  const base = normBridgeUrl(cfg.url);
  const ctrl = new AbortController();
  const ms = opt.timeoutMs || 10000;
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, ms);
  const headers = Object.assign({}, opt.headers || {});
  if (cfg.token) headers["X-Bridge-Token"] = cfg.token;
  if (opt.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json; charset=utf-8";
  try {
    const r = await fetch(base + path, {
      method: opt.method || "GET",
      headers,
      body: opt.body,
      signal: ctrl.signal,
      cache: "no-store",
      credentials: "omit"
    });
    const txt = await r.text();
    let data = null;
    try { data = txt ? JSON.parse(txt) : null; } catch (_) {}
    if (!r.ok) {
      const m = (data && (data.msg || data.error)) || ("HTTP " + r.status);
      if (r.status === 401 || r.status === 403) throw new Error("本地接口令牌不匹配（HTTP " + r.status + "）");
      throw new Error(m);
    }
    return { ok: true, data };
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error("连接本地接口超时（请确认已双击运行「启动本地AI接口.bat」）");
    const msg = String((e && e.message) || e);
    if (/Failed to fetch|NetworkError|ERR_CONNECTION/i.test(msg)) {
      throw new Error("本地接口未启动（请双击项目根目录的「启动本地AI接口.bat」）");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/* 收到导入事件后即由后台保存表格正文和索引。标签页可在事务提交前关闭。 */
let tableWrites = Promise.resolve();
function keepBrowserTable(record) {
  const write = tableWrites.then(async () => {
    const meta = record && { v: record.v, name: record.name, at: record.at, rows: record.rows, cols: record.cols, size: record.size, basis:record.basis };
    let fallback = false;
    try {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("adlog_store", 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains("kv")) req.result.createObjectStore("kv"); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction("kv", "readwrite");
          const store = tx.objectStore("kv");
          if (record) store.put(record, "table_v1"); else store.delete("table_v1");
          tx.oncomplete = resolve;
          tx.onabort = tx.onerror = () => reject(tx.error);
        });
      } finally { db.close(); }
    } catch (err) { fallback = !!record; }
    await sset({ adlog_tmeta_v1: meta ? JSON.stringify(meta) : "", adlog_table_v1: fallback ? JSON.stringify(record) : "" });
    return { ok: true, fallback };
  });
  tableWrites = write.catch(() => {});
  return write;
}

/* 报表先落本机，再由后台串行投递。旧请求完成时只能清除自己的快照。 */
let bridgeEdits = Promise.resolve();
let bridgeDeliveries = Promise.resolve();
function editBridgeQueue(fn) {
  const next = bridgeEdits.then(fn);
  bridgeEdits = next.catch(() => {});
  return next;
}
async function clearBridgeQueue() {
  await chrome.storage.local.remove(BRIDGE_PENDING_KEY);
  await chrome.alarms.clear(BRIDGE_ALARM);
}
async function armBridgeRetry() {
  if (!(await chrome.alarms.get(BRIDGE_ALARM))) await chrome.alarms.create(BRIDGE_ALARM, { periodInMinutes: 1 });
}
function deliverBridgeQueue() {
  const next = bridgeDeliveries.then(async () => {
    const entry = await editBridgeQueue(() => sget(BRIDGE_PENDING_KEY));
    if (!entry) return { ok: true, skipped: true };
    const cfg = await getBridgeCfg();
    if (cfg.url !== entry.url || (!entry.manual && (!cfg.enabled || !cfg.autoPush))) return { ok: false, skipped: true };
    let result;
    try {
      const health = await bridgeFetch(cfg, "/api/health", { timeoutMs: 3500 });
      if (health.data?.app !== "adledger-bridge") throw new Error("当前端口没有运行投放看板接口");
      const r = await bridgeFetch(cfg, "/api/sync", { method: "POST", body: JSON.stringify(entry.payload), timeoutMs: 20000 });
      if (!r.data?.ok) throw new Error("本地接口尚未确认收到报表");
      result = { ok: true, res: r.data };
    } catch (err) {
      if (!entry.manual) return { ok: false, pending: true, msg: "报表已暂存，连接恢复后会自动发送。" + err.message };
      result = { ok: false, msg: err.message };
    }
    await editBridgeQueue(async () => {
      if ((await sget(BRIDGE_PENDING_KEY))?.id === entry.id) await clearBridgeQueue();
    });
    return result;
  });
  bridgeDeliveries = next.catch(() => {});
  return next;
}
async function queueBridgeSnapshot(payload, force) {
  const accepted = await editBridgeQueue(async () => {
    const cfg = await getBridgeCfg();
    const manual = !cfg.enabled || !cfg.autoPush;
    if (manual && !force) return false;
    await tableWrites;
    await sset({ [BRIDGE_PENDING_KEY]: { id: crypto.randomUUID(), url: cfg.url, payload, manual } });
    await armBridgeRetry();
    return true;
  });
  return accepted ? deliverBridgeQueue() : { ok: false, skipped: true, msg: "自动推送已关闭" };
}
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === BRIDGE_ALARM) deliverBridgeQueue().catch(console.error);
});
async function resumeBridgeQueue() {
  if (await sget(BRIDGE_PENDING_KEY)) { await armBridgeRetry(); await deliverBridgeQueue(); }
}
chrome.runtime.onStartup.addListener(() => resumeBridgeQueue().catch(console.error));
chrome.runtime.onInstalled.addListener(() => resumeBridgeQueue().catch(console.error));

/* ---------------- 消息接口 ---------------- */
function reply(fn, sendResponse) {
  Promise.resolve()
    .then(fn)
    .then((r) => sendResponse(r))
    .catch((e) => sendResponse({ ok: false, msg: String((e && e.message) || e) }));
  return true;
}

async function resolveCfg(input) {
  const cfg = await getCfg();
  if (input) {
    for (const k of ["base", "user", "path"]) {
      if (input[k] != null) cfg[k] = String(input[k]).trim();
    }
    if (input.pass) cfg.pass = String(input.pass);
    if (input.encPass) cfg.encPass = String(input.encPass);
  }
  if (cfg.base && !/\/$/.test(cfg.base)) cfg.base += "/";
  return cfg;
}

/* ---------------- 聚水潭导出：下载监听 ---------------- */
/* 用户点导出后，浏览器会下载一个 xlsx/csv；这里记住它，等页面打开时提示「要不要读取」。
 * 只保存最新一个：连着导多个文件时，靠后的覆盖靠前的，避免列表越滚越长。 */
if (chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener(function (delta) {
    if (!delta || !delta.state || delta.state.current !== "complete") return;
    jxCapture(delta.id);
    chrome.downloads.search({id:delta.id}).then(([item])=>{
      const name=item?.filename?.replaceAll(String.fromCharCode(92),"/").split("/").pop();
      if(name && /[.](csv|tsv|xlsx)$/i.test(name)) chrome.runtime.sendMessage({type:"promo:download",name}).catch(()=>{});
    });
  });
}

async function jxCapture(id) {
  try {
    const list = await chrome.downloads.search({ id });
    const it = list && list[0];
    if (!it) return;
    const name = String(it.filename || "").split(/[\\/]/).pop() || "";
    if (!JX_EXT.test(name)) return;
    const seen = [it.url, it.finalUrl, it.referrer].filter(Boolean);
    if (!seen.some((u) => JX_HOST.test(u))) return;
    const item = {
      id: it.id,
      name: name,
      url: it.finalUrl || it.url || "",
      path: it.filename || "",
      size: it.fileSize || it.totalBytes || 0,
      at: Date.now()
    };
    await sset({ [JX_KEY]: [item] });
    try {
      await chrome.action.setBadgeBackgroundColor({ color: "#007aff" });
      await chrome.action.setBadgeText({ text: "1" });
    } catch (_) {}
    chrome.runtime.sendMessage({ type: "jx:pending", item }).catch(() => {});
  } catch (e) {
    console.warn("聚水潭导出文件识别失败", e);
  }
}

async function jxClear() {
  await sset({ [JX_KEY]: [] });
  try { await chrome.action.setBadgeText({ text: "" }); } catch (_) {}
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const type = (msg && msg.type) || "";

  if (type === "table:cache" && sender.url?.split(/[?#]/)[0] === chrome.runtime.getURL("app.html")) {
    return reply(() => keepBrowserTable(msg.record), sendResponse);
  }

  if (type === "jx:pending") {
    return reply(async () => {
      const arr = await sget(JX_KEY);
      return { ok: true, item: (Array.isArray(arr) && arr[0]) || null };
    }, sendResponse);
  }

  if (type === "jx:done") {
    return reply(async () => {
      await jxClear();
      return { ok: true };
    }, sendResponse);
  }

  if (type === "sync:status") {
    return reply(async () => {
      const cfg = await getCfg();
      const meta = await getMeta();
      return { ok: true, cfg: publicCfg(cfg), meta };
    }, sendResponse);
  }

  if (type === "sync:save") {
    return reply(async () => {
      const c = msg.cfg || {};
      const old = await getCfg();
      const next = Object.assign({}, old, {
        base: String(c.base || DEF.base).trim(),
        user: String(c.user || "").trim(),
        path: String(c.path || DEF.path).trim().replace(/^\/+/, ""),
        enc: !!c.enc
      });
      if (c.pass) next.pass = String(c.pass);
      if (c.clearPass) next.pass = "";
      if (c.encPass) next.encPass = String(c.encPass);
      if (c.clearEncPass) next.encPass = "";
      if (!/\/$/.test(next.base)) next.base += "/";
      await sset({ [CFG_KEY]: next });
      return { ok: true, cfg: publicCfg(next) };
    }, sendResponse);
  }

  if (type === "sync:test") {
    return reply(async () => {
      const cfg = await resolveCfg(msg.cfg);
      if (!cfg.user) return { ok: false, msg: "请先填写账号（坚果云登录邮箱）" };
      if (!cfg.pass) return { ok: false, msg: "请先填写应用密码" };
      try {
        /* 第一步：PROPFIND 根目录。GET 一个还不存在的文件，不同服务器会回 404 或 409，
           分不清「路径还没建」和「地址/权限有问题」，所以先确认认证与服务器地址。 */
        const PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>';
        const root = await dav(cfg, "PROPFIND", "", {
          headers: { Depth: "0", "Content-Type": "application/xml; charset=utf-8" },
          body: PROPFIND_BODY
        });
        if (root.status === 401 || root.status === 403) {
          return { ok: false, msg: "认证失败：账号或应用密码不对（HTTP " + root.status + "）" };
        }
        if (root.status === 404) return { ok: false, msg: "服务器地址不对（HTTP 404），检查「服务器」是否填了 https://dav.jianguoyun.com/dav/" };
        if (root.status !== 207 && !root.ok) return { ok: false, msg: "连接异常 HTTP " + root.status + "（服务器：" + cfg.base + "）" };

        /* 第二步：看目标文件存不存在。404/409 都说明还没建，首次同步会自动建目录+写文件 */
        const r = await dav(cfg, "GET", cfg.path);
        if (r.status === 401 || r.status === 403) return { ok: false, msg: "认证失败：账号或应用密码不对（HTTP " + r.status + "）" };
        if (r.status === 404 || r.status === 409) {
          return { ok: true, msg: "连接正常；远端文件还不存在，首次同步会自动创建目录与文件" };
        }
        if (!r.ok && r.status !== 206) return { ok: false, msg: "读取远端文件异常 HTTP " + r.status };
        return { ok: true, msg: "连接正常，远端文件已存在" };
      } catch (e) {
        return {
          ok: false,
          msg: "连接失败：" + ((e && e.message) || e) + "（检查网络、账号与应用密码）"
        };
      }
    }, sendResponse);
  }

  if (type === "sync:now") {
    return reply(async () => {
      const r = await syncNow();
      const meta = await getMeta();
      return Object.assign({}, r, { meta });
    }, sendResponse);
  }

  if (type === "jst:shops") {
    return reply(async () => jstShops(), sendResponse);
  }

  if (type === "jst:run") {
    return reply(async () => {
      jstCancelTask(jstActiveTask);
      const id = String(msg.runId || crypto.randomUUID());
      const task = {id,canceled:false,controller:new AbortController(),tempKey:JST_TMP+":"+encodeURIComponent(id),tabId:null,createdTab:false,staged:false,
        startedAt:Date.now(),startedClock:performance.now(),diagnostic:{schema:1,runId:id,extensionVersion:chrome.runtime.getManifest().version,startedAt:Date.now(),events:[]}};
      jstActiveTask = task;
      jstTrace(task,"抓取任务开始",{shopCount:Array.isArray(msg.condition?.shop)?msg.condition.shop.length:0,dateField:msg.condition?.dateFld||""});
      try {
        const result=await jstRun(msg.condition,task);
        jstTrace(task,"后台抓取任务结束",{outcome:"staged",rows:Number(result.count)||0,method:result.via||"",fileKind:result.rows?"rows":String(result.name||"").split(".").at(-1)});
        return result;
      } catch(error) {
        jstTrace(task,"后台抓取任务失败",{outcome:error.canceled?"cancelled":"failed",error:jstErrorDetail(error)});
        throw error;
      }
      finally {
        if (jstActiveTask === task) jstActiveTask = null;
        if (task.canceled && task.staged) await chrome.storage.local.remove(task.tempKey).catch(() => {});
        jstTrace(task,"后台任务收尾",{canceled:task.canceled,temporaryDataStaged:task.staged});
        await jstPersistDiagnostic(task).catch(() => {});
      }
    }, sendResponse);
  }

  /* 页面点「取消」：置位后，抓取流程会在下一个可中断点抛错退出、关掉临时标签页 */
  if (type === "jst:abort") {
    if (!msg.runId || jstActiveTask?.id === String(msg.runId)) jstCancelTask(jstActiveTask);
    sendResponse({ ok: true });
    return false;
  }

  if (type === "jst:result") {
    return reply(async () => jstFinishDiagnostic(String(msg.runId||""),msg.result||{}),sendResponse);
  }

  /* ---------------- AI 接口消息 ---------------- */
  if (type === "ai:getCfg") {
    return reply(async () => ({ ok: true, cfg: publicAiCfg(await getAiCfg()) }), sendResponse);
  }
  if (type === "ai:saveCfg") {
    return reply(async () => {
      const next = await resolveAiCfg(msg.cfg);
      await sset({ [AI_CFG_KEY]: next });
      return { ok: true, cfg: publicAiCfg(next) };
    }, sendResponse);
  }
  if (type === "ai:test") {
    return reply(async () => {
      const res = await aiChatRequest({
        cfg: msg.cfg,
        runId: "test_" + Date.now(),
        timeoutSec: 25,
        maxTokens: 20,
        temperature: 0,
        messages: [
          { role: "system", content: "You are a connection test assistant. Reply with OK only." },
          { role: "user", content: "Reply OK" }
        ]
      });
      return { ok: true, msg: "连接正常（模型：" + res.model + "）", model: res.model };
    }, sendResponse);
  }
  if (type === "ai:chat") {
    return reply(async () => aiChatRequest(msg), sendResponse);
  }
  if (type === "ai:abort") {
    abortAiRun(msg.runId);
    sendResponse({ ok: true });
    return false;
  }

  /* ---------------- 本地 Agent 接口消息 ---------------- */
  if (type === "bridge:getCfg") {
    return reply(async () => ({ ok: true, cfg: await getBridgeCfg() }), sendResponse);
  }
  if (type === "bridge:saveCfg") {
    return reply(async () => {
      const old = await getBridgeCfg();
      const c = msg.cfg || {};
      const next = Object.assign({}, old, {
        enabled: c.enabled != null ? !!c.enabled : old.enabled,
        url: normBridgeUrl(c.url || old.url),
        token: c.token != null ? String(c.token).trim() : old.token,
        autoPush: c.autoPush != null ? !!c.autoPush : old.autoPush,
        pollSec: c.pollSec != null ? Math.max(5, Math.min(120, Number(c.pollSec) || 10)) : old.pollSec
      });
      await editBridgeQueue(async () => {
        await sset({ [BRIDGE_CFG_KEY]: next });
        if (!next.enabled || !next.autoPush || next.url !== old.url) await clearBridgeQueue();
      });
      return { ok: true, cfg: next };
    }, sendResponse);
  }
  if (type === "bridge:ping") {
    return reply(async () => {
      const cfg = Object.assign(await getBridgeCfg(), msg.cfg || {});
      const r = await bridgeFetch(cfg, "/api/health", { timeoutMs: 3500 });
      if (r.data?.app !== "adledger-bridge") throw new Error("这个地址没有运行投放看板接口");
      if (!msg.cfg && cfg.enabled && cfg.autoPush) {
        const sent = await deliverBridgeQueue();
        if (sent.res) Object.assign(r.data, sent.res, { lastSyncAt: sent.res.syncedAt });
      }
      return { ok: true, health: r.data };
    }, sendResponse);
  }
  if(type==="promo:summary" && sender.url?.split(/[?#]/)[0]===chrome.runtime.getURL("app.html")){
    return reply(async()=>bridgeFetch(await getBridgeCfg(),"/api/promotion",{method:"POST",body:JSON.stringify({rows:msg.rows})}),sendResponse);
  }
  if (type === "bridge:push") {
    return reply(() => queueBridgeSnapshot(msg.payload || {}, !!msg.force), sendResponse);
  }
  if (type === "bridge:pull") {
    return reply(async () => {
      const cfg = await getBridgeCfg();
      const [diag, prop] = await Promise.all([
        bridgeFetch(cfg, "/api/diagnosis", { timeoutMs: 5000 }).catch(() => ({ ok: false, data: null })),
        bridgeFetch(cfg, "/api/proposals", { timeoutMs: 5000 }).catch(() => ({ ok: false, data: null }))
      ]);
      const known = new Set(Array.isArray(msg.knownReports) ? msg.knownReports : []);
      const missing = (diag.data?.historyIds || []).filter(key => !known.has(key)).slice(0, 12);
      return {
        ok: true,
        missing,
        diagnosis: diag.ok ? diag.data : null,
        proposals: prop.ok ? prop.data : null
      };
    }, sendResponse);
  }
  if (type === "bridge:report") {
    return reply(async () => {
      const r = await bridgeFetch(await getBridgeCfg(), "/api/diagnosis?report=" + encodeURIComponent(msg.key), {timeoutMs:12000});
      return {ok:r.ok, report:r.data?.report};
    }, sendResponse);
  }
  if (type === "bridge:ack") {
    return reply(async () => {
      const cfg = await getBridgeCfg();
      const r = await bridgeFetch(cfg, "/api/proposals/ack", {
        method: "POST",
        body: JSON.stringify(msg.payload || {}),
        timeoutMs: 5000
      });
      return { ok: true, res: r.data };
    }, sendResponse);
  }

  return false;
});

/* 点图标：已经开着就切过去，没开就新开一个标签页 */
chrome.action.onClicked.addListener(async () => {
  const target = chrome.runtime.getURL("app.html");
  const saved = await sget(TAB_KEY);
  if (saved) {
    try {
      const tab = await chrome.tabs.update(saved, { active: true, url: target });
      if (tab) {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
        return;
      }
    } catch (_) {}
  }
  const tab = await chrome.tabs.create({ url: target });
  if (tab && tab.id) await sset({ [TAB_KEY]: tab.id });
});

// 每个站点仅允许用户明确登记的一个平台，重新读取当前页面身份。
async function registerPromoPage(url, platform) {
  const {protocol,origin}=new URL(url);
  if(protocol!=='https:')throw Error('请输入已登录后台的 HTTPS 地址');
  const pattern=origin+'/*';
  const sites=await sget('promoSites')||{};
  if(sites[origin] && sites[origin]!==platform)throw Error('该站点已绑定其他平台');
  const tabs=await chrome.tabs.query({url:pattern});
  if(tabs.length!==1)throw Error('请保留一个该站点的登录页面后再连接');
  const id='promo-'+origin.replace(/[^a-z0-9]/gi,'-');
  if(!(await chrome.scripting.getRegisteredContentScripts({ids:[id]})).length){
    await chrome.scripting.registerContentScripts([{id,matches:[pattern],js:['promotion-page.js'],runAt:'document_idle'}]);
  }
  await sset({promoSites:{...sites,[origin]:platform}});
  await chrome.scripting.executeScript({target:{tabId:tabs[0].id},files:['promotion-page.js']});
  const result=await chrome.tabs.sendMessage(tabs[0].id,{type:'promo:identify'});
  if(!result?.id&&!result?.name)throw Error(result?.error||'无法识别店铺');
  return {ok:true,...result};
}
async function promoIdentity(platform,shop,origin){
  const sites=await sget('promoSites')||{};
  const urls=Object.keys(sites).filter(site=>sites[site]===platform&&(!origin||origin===site));
  if(!urls.length)throw Error('尚未登记实际推广后台，自动同步暂停，请手动核对');
  const tabs=await chrome.tabs.query({url:urls.map(site=>site+'/*')});
  if(tabs.length!==1)throw Error('请保留唯一已登记的推广页面');
  const result=await chrome.tabs.sendMessage(tabs[0].id,{type:'promo:identify'});
  if(!result?.id&&!result?.name)throw Error(result?.error||'当前店铺不可识别');
  if(shop&&result.id&&result.id!==shop)throw Error('当前登录店铺与报表不一致');
  return {ok:true,...result};
}
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if(sender.url?.split(/[?#]/)[0]===chrome.runtime.getURL('app.html')){
    if(msg.type==='promo:register')return reply(()=>registerPromoPage(msg.url,msg.platform),respond);
    if(msg.type==='promo:verify')return reply(()=>promoIdentity(msg.platform,msg.shop),respond);
  }
  if(msg.type==='promo:visible'&&sender.tab&&sender.frameId===0){
    return reply(async()=>{
      const origin=new URL(sender.url).origin;
      const platform=(await sget('promoSites'))?.[origin];
      if(!platform)throw Error('未登记的来源');
      const verified=await promoIdentity(platform,msg.current?.id,origin);
      if(verified.id!==msg.current?.id||verified.name!==msg.current?.name)throw Error('店铺已切换，请重新同步');
      return chrome.runtime.sendMessage({type:'promo:table',platform,id:verified.id,name:verified.name,rows:msg.rows});
    },respond);
  }
});

chrome.alarms.onAlarm.addListener(async alarm=>{
  if(alarm.name!=="promo-daily")return;
  try{
    const {data}=await bridgeFetch(await getBridgeCfg(),"/api/promotion/schedule",{});
    if(!data.due||await sget("promoLastCheck")===data.day)return;
    await sset({promoLastCheck:data.day});
    await chrome.runtime.sendMessage({type:"promo:daily"});
  }catch{
    await chrome.alarms.clear("promo-daily");
    chrome.runtime.sendMessage({type:"promo:stopped"}).catch(()=>{});
  }
});

// 助手独立于同步登记。授权只用于当前用户选择的标签页，不改变店铺绑定。
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if(!['pdd','dy','tb'].includes(msg.platform))return;
  if(msg.type==='guide:open' && sender.url?.split(/[?#]/)[0]===chrome.runtime.getURL('app.html')){
    return reply(async()=>{
      const url=new URL(msg.origin);
      if(url.protocol!=='https:')throw Error('需要 HTTPS 报表地址');
      const tabs=await chrome.tabs.query({url:url.origin+'/*'});
      if(tabs.length!==1)throw Error('请保留一个该站点的报表标签页');
      const target={tabId:tabs[0].id};
      await chrome.scripting.executeScript({target,files:['adaptation.js']});
      await chrome.scripting.executeScript({target,func:platform=>globalThis.openLedgerGuide(platform),args:[msg.platform]});
      await chrome.tabs.update(target.tabId,{active:true});
      await chrome.windows.update(tabs[0].windowId,{focused:true});
      return {ok:true};
    },respond);
  }
  if(msg.type==='guide:save' && sender.tab && sender.frameId===0 && sender.url?.startsWith('https://')){
    return reply(async()=>{
      const {steps,tables,platform,startedAt}=msg;
      if(!Array.isArray(steps)||!Array.isArray(tables)||steps.length>80||tables.length>15)throw Error('适配包格式错误');
      const mode=platform==='pdd'?{dateControl:'calendar',refresh:'on-date-change',exportAvailable:false}:{};
      await sset({['guide:'+platform]:{platform,...mode,origin:new URL(sender.url).origin,startedAt,savedAt:Date.now(),steps,tables}});
      return {ok:true};
    },respond);
  }
});
