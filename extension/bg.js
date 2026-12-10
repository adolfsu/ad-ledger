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
  if (meta && meta.etag) headers["If-None-Match"] = meta.etag;
  const r = await dav(cfg, "GET", cfg.path, { headers });
  if (r.status === 304) return { status: "same" };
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
async function putRemote(cfg, data, etag, remoteEnc) {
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
  const recs = pj(kv[K.recs], []);
  return {
    records: Array.isArray(recs) ? recs : [],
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

async function syncNow() {
  if (running) return running;
  running = (async () => {
    const cfg = await getCfg();
    if (!cfg.user || !cfg.pass) {
      return { ok: false, code: "nocfg", msg: "还没填同步账号" };
    }
    const meta = await getMeta();
    const local = await readLocal();
    const hash = dataHash(local);

    let remote = null, etag = "", remoteEnc = false, got304 = false;
    try {
      const fr = await fetchRemote(cfg, meta);
      if (fr.status === "ok") { remote = fr.data; etag = fr.etag; remoteEnc = !!fr.enc; }
      else if (fr.status === "same") { got304 = true; etag = meta.etag || ""; }
    } catch (e) {
      await patchMeta({ error: e.message, lastTryAt: Date.now() });
      return { ok: false, code: "net", msg: e.message };
    }

    /* 远端没变（304）+ 本机也没变 + 上次没有失败的推送 → 什么都不做，省一次上传 */
    if (got304 && meta.etag && meta.localHash === hash) {
      const m2 = await patchMeta({ lastAt: Date.now(), lastCheckAt: Date.now(), error: "" });
      return { ok: true, code: "same", changed: false, msg: "已是最新", meta: m2 };
    }

    const merged = mergeData(local, remote, meta);
    const localChanged =
      !sameRecs(local.records, merged.records) ||
      !same(local.shops, merged.shops) ||
      !same(local.imgs, merged.imgs) ||
      !same(local.prefs, merged.prefs) ||
      !same(local.aiProfile || null, merged.aiProfile || null);

    if (localChanged) {
      const patch = {};
      if (!sameRecs(local.records, merged.records)) patch[K.recs] = JSON.stringify(merged.records);
      if (!same(local.shops, merged.shops)) patch[K.shops] = JSON.stringify(merged.shops);
      if (!same(local.imgs, merged.imgs)) patch[K.imgs] = JSON.stringify(merged.imgs);
      if (!same(local.prefs, merged.prefs)) patch[K.prefs] = JSON.stringify(merged.prefs);
      if (!same(local.aiProfile || null, merged.aiProfile || null) && merged.aiProfile) {
        patch[K.aiProfile] = JSON.stringify(merged.aiProfile);
      }
      await sset(patch);
      /* 通知已打开的页面：数据变了，刷新一下才不会拿旧数据继续写 */
      chrome.runtime.sendMessage({ type: "sync:applied", count: merged.records.length }).catch(() => {});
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
      ? (meta.localHash !== hash || localChanged)
      : (firstSync ||
         localChanged ||
         !sameRecs(remote.records || [], merged.records) ||
         !same(remote.shops || {}, merged.shops) ||
         !same(remote.linkImgs || remote.imgs || {}, merged.imgs) ||
         !same(remote.aiProfile || null, merged.aiProfile || null));

    let pushed = false, newEtag = etag;
    if (needPush) {
      const deviceId = await ensureDevice();
      payload.device = deviceId;
      try {
        let res = await pushSafely(cfg, payload, etag, meta, remoteEnc);
        if (res.conflict) {
          /* 别的设备刚写过：重拉、重合并、再写一次 */
          const again = await fetchRemote(cfg, {});
          if (again.status !== "ok") throw new Error("远端持续被占用，请稍后再试");
          remoteEnc = !!again.enc;
          const merged2 = mergeData(await readLocal(), again.data, meta);
          data = merged2;
          payload = build(merged2);
          payload.device = deviceId;
          res = await pushSafely(cfg, payload, again.etag, meta, remoteEnc);
          if (res.conflict) throw new Error("远端持续被占用，请稍后再试");
          /* 第二轮合并可能又带回了远端的新数据，落到本机 */
          const local2 = await readLocal();
          const patch2 = {};
          if (!sameRecs(local2.records, merged2.records)) patch2[K.recs] = JSON.stringify(merged2.records);
          if (!same(local2.shops, merged2.shops)) patch2[K.shops] = JSON.stringify(merged2.shops);
          if (!same(local2.imgs, merged2.imgs)) patch2[K.imgs] = JSON.stringify(merged2.imgs);
          if (!same(local2.aiProfile || null, merged2.aiProfile || null) && merged2.aiProfile) {
            patch2[K.aiProfile] = JSON.stringify(merged2.aiProfile);
          }
          if (Object.keys(patch2).length) await sset(patch2);
        }
        newEtag = res.etag || newEtag;
        pushed = true;
      } catch (e) {
        await patchMeta({ error: e.message, lastTryAt: Date.now() });
        return { ok: false, code: "net", msg: e.message, changed: localChanged };
      }
    }

    const nextMeta = await patchMeta({
      etag: newEtag,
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
async function pushSafely(cfg, payload, etag, meta, remoteEnc) {
  const dirKey = cfg.base + "|" + cfg.path;
  if (meta.dirsReady !== dirKey) {
    await ensureDirs(cfg);
    await patchMeta({ dirsReady: dirKey });
  }
  let res = await putRemote(cfg, payload, etag, remoteEnc);
  if (res.conflict || res.ok) return res;
  if (res.status === 409) {
    await ensureDirs(cfg);
    return putRemote(cfg, payload, etag, remoteEnc);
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
const JST_REPORT_URL = "https://ss.erp321.com/profit-report/goods-profit";
const jstWait = (ms) => new Promise((r) => setTimeout(r, ms));

/* 取消：页面点「取消」时置位，抓取流程在每个可中断点检查一次就抛错退出。
 * 这样按钮、进度胶囊、后台循环三边同时收口，不会出现「界面关了后台还在跑」。 */
let jstAbort = false;
let jstRunning = false;
function jstTick() { if (jstAbort) { const e = new Error("已取消"); e.canceled = true; throw e; } }

/* done/total 可选：知道总页数时页面用它画确定进度条，不知道就转不确定动画 */
function jstStep(text, done, total, rows) {
  try {
    const msg = { type: "jst:progress", text: text };
    if (done != null) msg.done = done;
    if (total != null) msg.total = total;
    if (rows != null) msg.rows = rows;
    const p = chrome.runtime.sendMessage(msg);
    if (p && p.catch) p.catch(() => {});
  } catch (_) {}
}

/* 优先复用已打开的报表页，没有就后台开一个（用户看不到切页），用完关掉 */
async function jstEnsureTab() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: "https://ss.erp321.com/*" }); } catch (_) {}
  if (tabs && tabs.length) return { id: tabs[0].id, created: false };

  jstStep("打开聚水潭利润报表页…");
  const t = await chrome.tabs.create({ url: JST_REPORT_URL, active: false });
  for (let i = 0; i < 60; i++) {
    await jstWait(500);
    jstTick();
    let cur = null;
    try { cur = await chrome.tabs.get(t.id); } catch (_) { break; }
    if (cur && cur.status === "complete") break;
  }
  await jstWait(1500);   /* 再给页面的框架脚本和登录态一点时间 */
  jstTick();
  return { id: t.id, created: true };
}

/* 老版本扩展升级后，已经开着的页面没有注入新的内容脚本，主动补一次 */
async function jstEnsureScript(tabId) {
  try {
    if (chrome.scripting && chrome.scripting.executeScript) {
      await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ["jst.js"] });
    }
  } catch (_) {}
}

async function jstCall(tabId, path, data, page) {
  let last = null;
  for (let i = 0; i < 14; i++) {
    jstTick();
    try {
      const r = await chrome.tabs.sendMessage(tabId, { type: "jst:api", path: path, data: data, page: page });
      if (r) return r;
    } catch (e) { last = e; }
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

async function jstPull(tabId, cond) {
  const page = { currentPage: 1, pageSize: 100 };
  const first = await jstCall(tabId, "OrderSku/GetPFSkuV3List", { isAds: false, condition: cond }, page);
  if (!first || !first.ok) throw new Error((first && first.msg) || "查询失败");
  const d = (first.json && first.json.data) || {};
  const heads = (d.fldHeads || []).filter((h) => h && h.fld && !h.noShow);
  const flds = heads.map((h) => h.fld);
  if (!flds.length) throw new Error("接口没有返回列定义");
  const list = jstPickList(d, flds);
  if (!list) throw new Error("接口没有返回明细数据");

  const pg = (first.json && first.json.page) || {};
  const pages = Math.min(Number(pg.pages) || 1, 200);
  const count = Number(pg.count) || 0;
  const rows = [heads.map((h) => String(h.title || h.fld).replace(/\s+/g, " ").trim())];
  list.forEach((it) => rows.push(flds.map((f) => jstCell(it[f]))));

  if (pages > 1) {
    const got = () => Math.max(0, rows.length - 1);
    jstStep("正在抓取 第 1/" + pages + " 页 · 已获取 " + got() + " 行", 1, pages, got());
    let done = 1;
    for (let p = 2; p <= pages; p += 3) {
      jstTick();
      const batch = [];
      for (let q = p; q < Math.min(p + 3, pages + 1); q++) {
        batch.push(
          jstCall(tabId, "OrderSku/GetPFSkuV3List", { isAds: false, condition: cond }, { currentPage: q, pageSize: 100 })
            .then((r) => {
              const dd = (r && r.ok && r.json && r.json.data) || {};
              const ll = jstPickList(dd, flds) || [];
              ll.forEach((it) => rows.push(flds.map((f) => jstCell(it[f]))));
              done++;
            })
            .catch(() => {})
        );
      }
      await Promise.all(batch);
      jstTick();
      const cur = Math.min(done, pages);
      jstStep("正在抓取 第 " + cur + "/" + pages + " 页 · 已获取 " + got() + " 行", cur, pages, got());
    }
  }

  /* 表头可能重复（同名指标多次出现），加序号区分，避免导入时列对不上 */
  const seen = {};
  for (let i = 1; i < rows[0].length; i++) {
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

/* 导出地址拿到后要真正取回文件。两条通道并联尝试：
 *   ① 页面通道（jst.js）：同站请求，Lax Cookie 天然带上，是主路径
 *   ② 后台通道：Service Worker 有 host_permissions 不受 CORS 限制，但跨站可能丢 Cookie
 * 两边的失败原因都记下来，一起报给用户，免得反复盲试。
 */
function jstU8FromB64(b64) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

async function jstGrabFilePage(tabId, url) {
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: "jst:file", url: url });
    if (r && r.ok && r.b64) {
      return { ok: true, u8: jstU8FromB64(r.b64), kind: r.kind, via: "page" };
    }
    return { ok: false, msg: (r && r.msg) || "页面没有拿到文件" };
  } catch (e) {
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

async function jstGrabFileBg(url) {
  let last = null;
  for (let i = 0; i < 4; i++) {
    jstTick();
    if (i) await jstWait(1200 * i);
    try {
      const resp = await fetch(url, { credentials: "include", cache: "no-store" });
      const ct = (resp.headers.get("content-type") || "").split(";")[0];
      const u8 = new Uint8Array(await resp.arrayBuffer());
      if (!u8.length) { last = "HTTP " + resp.status + " 内容为空（0 字节）"; continue; }
      const sn = jstSniff(u8);
      if (sn) return { ok: true, u8: sn.at ? u8.subarray(sn.at) : u8, kind: sn.kind, via: "bg" };
      last = (resp.ok ? "" : "HTTP " + resp.status + " ") + (ct || "无 type") + "，前 48 字节 " + jstByteHead(u8);
    } catch (e) {
      last = "请求失败：" + ((e && e.message) || e);
    }
  }
  return { ok: false, msg: last || "后台没有拿到文件" };
}

async function jstGrabFile(tabId, url) {
  const a = await jstGrabFilePage(tabId, url);
  if (a.ok) return a;
  jstStep("改用后台通道重试…");
  const b = await jstGrabFileBg(url);
  if (b.ok) return b;
  return { ok: false, msg: "下载失败（页面通道：" + a.msg + "；后台通道：" + b.msg + "）" };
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

async function jstRun(cond) {
  if (!cond || !Array.isArray(cond.shop) || !cond.shop.length) throw new Error("没有选择店铺");
  const stopAlive = jstKeepAlive();
  const got = await jstEnsureTab();
  try {
    await jstEnsureScript(got.id);
    jstTick();

    jstStep("查询本次数据量…");
    const q = await jstCall(got.id, "OrderSku/GetPFSkuV3List", { isAds: false, condition: cond });
    if (!q.ok) throw new Error(q.msg || "查询失败");
    const count = (q.json && q.json.page && q.json.page.count) || 0;
    if (!count) throw new Error("这个条件下没有数据" + (cond.dateFld === "send_date" ? "（当前按发货时间统计，还没发货的订单不计入，可换更长的区间或改回支付时间）" : "") + "，换个时间范围或店铺试试");

    jstStep("已查到 " + count + " 行，正在生成导出文件…");
    const ec = Object.assign({}, cond, {
      isExport: true,
      showCsgTypes: ["last"],
      isExportCond: false,
      exportType: "pfsku3",
      dateOrderType: null,
      isShowProption: true,
      isShowNoFeeCsg: false
    });
    const ex = await jstCall(got.id, "AdaptiveExport/ExprotPfSkuV3PfNew", {
      exportCondition: JSON.stringify({ isAds: false, condition: ec }),
      lineCount: count
    });
    if (!ex.ok) throw new Error(ex.msg || "导出失败");
    const rawUrl = ex.json && ex.json.data && ex.json.data.url;
    if (!rawUrl) throw new Error("接口没有返回下载地址" + (ex.json && ex.json.msg ? "：" + ex.json.msg : ""));
    const url = jstNormUrl(rawUrl);

    jstStep("等待服务端生成文件…");
    const got2 = await jstGrabFile(got.id, url);
    jstTick();
    if (!got2.ok) {
      /* 文件取不回来就换一条路：直接分页查数据自己拼表，完全不依赖文件 */
      jstStep("文件取不回来，改为直接读取数据…");
      try {
        const pulled = await jstPull(got.id, cond);
        const dd = new Date();
        const p2 = (n) => (n < 10 ? "0" : "") + n;
        const nm = "利润报表-" + dd.getFullYear() + p2(dd.getMonth() + 1) + p2(dd.getDate()) + "-" + p2(dd.getHours()) + p2(dd.getMinutes()) + ".csv";
        await chrome.storage.local.set({ [JST_TMP]: { name: nm, rows: pulled.rows, count: pulled.count, at: Date.now(), kind: "rows" } });
        return { ok: true, count: pulled.count, name: nm, size: 0, via: "pull", rows: true, note: got2.msg };
      } catch (e2) {
        /* 两条路都断了：让浏览器自己下，文件落到下载目录，看板那边的下载监听会提示读取 */
        let kicked = false;
        try {
          const k = await chrome.tabs.sendMessage(got.id, { type: "jst:kick", url: url });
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
    await chrome.storage.local.set({ [JST_TMP]: { name: name, b64: jstB64(u8), count: count, at: Date.now() } });
    return { ok: true, count: count, name: name, size: u8.length, url: url, via: got2.via };
  } finally {
    stopAlive();
    if (got.created) { try { await chrome.tabs.remove(got.id); } catch (_) {} }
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
    const meta = record && { v: record.v, name: record.name, at: record.at, rows: record.rows, cols: record.cols, size: record.size };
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
      /* 上一次还没退出（比如刚点过取消）就先让它收尾，避免两轮抓取同时写同一份临时文件。
       * 收尾期间不要清取消位，否则旧的一轮会以为自己没被取消。 */
      for (let i = 0; i < 40 && jstRunning; i++) { jstAbort = true; await jstWait(50); }
      if (jstRunning) throw new Error("上一次抓取还没退出，请刷新页面后重试");
      jstAbort = false;
      jstRunning = true;
      try { return await jstRun(msg.condition); }
      finally { jstRunning = false; }
    }, sendResponse);
  }

  /* 页面点「取消」：置位后，抓取流程会在下一个可中断点抛错退出、关掉临时标签页 */
  if (type === "jst:abort") {
    jstAbort = true;
    sendResponse({ ok: true });
    return false;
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
