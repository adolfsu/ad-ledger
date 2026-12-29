/* 由 build/build.js 从 index.html 自动生成，请勿直接修改本文件。
 *  改逻辑请改 index.html，然后执行：node build/build.js
 *  版本：3.18.1
 */
"use strict";

(async function boot() {
  if (!window.ST) throw new Error("store.js 未加载");
  await ST.load();   // 本地存储整块读进内存，后续读写同步完成

  /* ================= 以下为 index.html 原内联脚本 ================= */

/* ================= 内嵌默认数据（当前导出） ================= */
const EMBEDDED_CSV_B64 = "";
/* 内置记录备份（用户 2026-11-12 导出）：首次打开自动灌入本地存储，只做一次 */
const __SEED__=(()=>{ try{ const n=document.getElementById("seedJson"); return n?JSON.parse(n.textContent||"null"):null; }catch(e){ return null; } })();
window.__SEED__=__SEED__;

/* ================= 配置 ================= */
const DEFAULT_COLS = [
  "店铺名称","日期","店铺款式编码","商品名称","图片",
  "商品销售数据-商品销售金额(扣退)","商品销售数据-商品销售成本(扣退)",
  "利润-经营利润","经营利润-占比","利润-毛利额","毛利额-占比",
  "利润-其中：推广费","其中：推广费-占比"
];
const CLICK_COLS = new Set(["店铺名称","日期","店铺款式编码","商品名称"]);
const COPY_COLS = new Set(["店铺款式编码","商品名称"]);
const MONEY_COLS = new Set(["商品销售数据-商品销售金额(扣退)","商品销售数据-商品销售成本(扣退)","利润-经营利润","利润-毛利额","利润-其中：推广费"]);
const PCT_COLS = new Set(["经营利润-占比","毛利额-占比","其中：推广费-占比"]);
const SALES_COL="商品销售数据-商品销售金额(扣退)";
const RATE_BASE={"经营利润-占比":"利润-经营利润","毛利额-占比":"利润-毛利额","其中：推广费-占比":"利润-其中：推广费"};
const MONEY_LABELS = {"商品销售数据-商品销售金额(扣退)":"销售金额","商品销售数据-商品销售成本(扣退)":"销售成本","利润-经营利润":"经营利润","利润-毛利额":"毛利额","利润-其中：推广费":"推广费"};
const DEFAULT_SORT = {col:"日期", dir:1};
const REC_COL_W = 214;   // 「调整记录」列宽（固定在最右，不参与列管理）
const NUM_OP_LABEL = {gt:"＞", gte:"≥", lt:"＜", lte:"≤", eq:"=", ne:"≠"};
/* 列显示别名（仅影响展示，内部键保持 CSV 原列名） */
const COL_ALIAS = {
  "店铺款式编码":"链接ID",
  "商品名称":"链接标题",
  "商品销售数据-商品销售金额(扣退)":"成交金额",
  "商品销售数据-商品销售成本(扣退)":"商品成本",
  "利润-经营利润":"净利润",
  "经营利润-占比":"净利润率",
  "利润-毛利额":"毛利润",
  "毛利额-占比":"毛利率",
  "利润-其中：推广费":"推广费用",
  "其中：推广费-占比":"推广费占比"
};
const dispName = c => Object.hasOwn(COL_ALIAS,c)?COL_ALIAS[c]:c;

/* ================= 状态 ================= */
let HEADERS = [];
let ROWS = [];               // 全部行（对象数组）
let visibleCols = [...DEFAULT_COLS];
let searchText = "";
let colFilters = {};         // col -> {type:'values', vals:Set} | {type:'text', text}
let sort = {...DEFAULT_SORT};
let page = 1, pageSize = 100;
let filtered = [];           // 当前筛选+排序结果
let colWidths = {};          // 拖动调整后的列宽（px）
let fixedLayout = false;     // 是否已切换为固定列宽布局

const $ = id => document.getElementById(id);

/* ================= 表格数据本地保存（覆盖式） =================
 * 导入的利润表存在本机，关掉页面再打开会自动恢复；
 * 再次导入新表格时整条覆盖，不累加、不冲突。 */
const TABLE_KEY = "adlog_table_v1";        /* v2.2.0 的旧键：整份 JSON，只用于迁移/兜底 */
const TABLE_META_KEY = "adlog_tmeta_v1";   /* 小索引：文件名、行数、时间、体积（很小，同步可读） */
const IDB_NAME = "adlog_store", IDB_STORE = "kv", IDB_TABLE = "table_v1";
let _noPersist = false;      // 从缓存恢复时不回写，省一次 IO
let _restoring = false;      // 恢复中：提示语换成「已恢复」
let lastTableText = "", lastTableName = "";   // 最近一次导入的原文：清除后「撤销」用它原样恢复

/* ---------- IndexedDB：存表格正文 ----------
 * localStorage 只有 5MB（还按 UTF-16 双字节算，中文表格实际只能装两兆多字符）。
 * IndexedDB 的配额是磁盘可用空间的一部分，浏览器实测报到 10GB 量级，
 * 几十万行的利润表也放得下。单文件版与扩展版都走这里，容量一致。 */
let _idbP = null;
function idbOpen(){
  if(_idbP) return _idbP;
  _idbP = new Promise((res, rej) => {
    let req;
    try{ req = indexedDB.open(IDB_NAME, 1); }catch(e){ return rej(e); }
    req.onupgradeneeded = () => {
      const db = req.result;
      if(!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error || new Error("indexedDB 打不开"));
    req.onblocked = () => rej(new Error("indexedDB 被其它页面占用"));
  });
  return _idbP;
}
function idbRun(mode, fn){
  return idbOpen().then(db => new Promise((res, rej) => {
    let tx, rq;
    try{ tx = db.transaction(IDB_STORE, mode); rq = fn(tx.objectStore(IDB_STORE)); }
    catch(e){ return rej(e); }
    tx.oncomplete = () => res(rq && ("result" in rq) ? rq.result : true);
    tx.onerror = () => rej(tx.error || new Error("indexedDB 读写失败"));
    tx.onabort = () => rej(tx.error || new Error("indexedDB 中断（多半是空间不足）"));
  }));
}
const idbGet = k => idbRun("readonly", st => st.get(k));
/* 请求「持久化」权限：被授予后浏览器不会在磁盘紧张时自动清掉 IndexedDB。
   不支持或被拒绝都无所谓，只是少一层保险。 */
function idbPersist(){
  try{
    if(!navigator.storage || !navigator.storage.persist) return;
    navigator.storage.persisted()
      .then(p => p ? true : navigator.storage.persist())
      .catch(() => {});
  }catch(e){}
}
const idbPut = (k, v) => idbRun("readwrite", st => st.put(v, k));
const idbDel = k => idbRun("readwrite", st => st.delete(k));

const fmtSize = n => {
  const v = Number(n) || 0;
  if(v >= 1073741824) return (v / 1073741824).toFixed(1) + " GB";
  if(v >= 1048576) return (v / 1048576).toFixed(1) + " MB";
  if(v >= 1024) return Math.round(v / 1024) + " KB";
  return v + " B";
};

function tableMetaGet(){
  try{
    const j = JSON.parse(ST.get(TABLE_META_KEY) || "null");
    return (j && (j.rows || j.name)) ? j : null;
  }catch(e){ return null; }
}
/* v2.2.0 存在 localStorage 里的全文：读到就搬进 IndexedDB，再把 localStorage 腾空 */
function tableLegacyTake(){
  try{
    const j = JSON.parse(ST.get(TABLE_KEY) || "null");
    return (j && typeof j.text === "string" && j.text) ? j : null;
  }catch(e){ return null; }
}
function tableCacheLoad(){
  const legacy = tableLegacyTake();
  if(legacy){
    tableCacheSet(legacy.text, legacy.name, legacy);   /* 迁移：写入 IDB + 生成索引 */
    return Promise.resolve(legacy);
  }
  const meta = tableMetaGet();
  if(!meta) return Promise.resolve(null);
  return idbGet(IDB_TABLE).then(rec => (rec && typeof rec.text === "string" && rec.text) ? rec : null)
    .catch(e => { console.warn("[table] IndexedDB 读取失败", e); return null; });
}
async function tableCacheWrite(full){
  if(window.ST && window.chrome?.runtime?.id){
    try{
      const result=await chrome.runtime.sendMessage({type:"table:cache",record:full});
      if(result?.ok) return result;
    }catch(e){ /* 非扩展环境或数据超出单条消息限额时使用页面的 IndexedDB。 */ }
  }
  return full ? idbPut(IDB_TABLE,full) : idbDel(IDB_TABLE);
}
function tableCacheSet(text, name, meta){
  if(_noPersist) return;
  const body = String(text || "");
  const rec = {
    v: 2,
    name: name || (meta && meta.name) || "表格",
    at: (meta && meta.at) || Date.now(),
    rows: ROWS.length || (meta && meta.rows) || 0,
    cols: HEADERS.length || (meta && meta.cols) || 0,
    basis:meta?.basis||"文件导入 · 口径待核对",
    size: body.length
  };
  /* 小索引同步写：徽章要立刻出现，启动时靠它判断「有没有东西要恢复」 */
  try{ ST.set(TABLE_META_KEY, JSON.stringify(rec)); }catch(e){}
  paintSrcChip();
  const full = Object.assign({}, rec, { text: body });
  tableCacheWrite(full).then(result => {
    /* 正文已在 IDB，旧的 localStorage 全文可以释放了 */
    if(!result?.fallback) try{ ST.set(TABLE_KEY, ""); }catch(e){}
    idbPersist();
  }).catch(err => {
    console.warn("[table] IndexedDB 写入失败，退回 localStorage", err);
    try{
      ST.set(TABLE_KEY, JSON.stringify(full));
      toast("表格已保存到本机（兼容模式，上限约 5 MB）","warn");
    }catch(e2){
      const mb = Math.max(0.1, body.length * 2 / 1048576).toFixed(1);
      toast(`表格较大（约 ${mb} MB），本机存储放不下，本次未保存；下次打开需重新导入`);
    }
  });
}
function tableCacheClear(){
  /* 构建禁止 removeItem：写空串即视为「没有保存」 */
  try{ ST.set(TABLE_META_KEY, ""); ST.set(TABLE_KEY, ""); }catch(e){}
  tableCacheWrite(null).catch(() => {});
  paintSrcChip();
}
function fmtSavedAt(t){
  const d = new Date(Number(t) || 0);
  if(isNaN(d.getTime())) return "";
  const p = n => String(n).padStart(2, "0");
  const now = new Date();
  const same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const hm = p(d.getHours()) + ":" + p(d.getMinutes());
  return same ? ("今天 " + hm) : (p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + hm);
}
function paintSrcChip(){
  const box = $("srcChip"); if(!box) return;
  const c = tableMetaGet();
  if(!c){ box.classList.remove("on"); box.innerHTML = ""; return; }
  box.classList.add("on");
  const sizeTx = c.size ? fmtSize(c.size) : "";
  box.title = "表格数据已保存在本机：" + (c.name || "") + "（" + (c.rows || 0) + " 行" + (sizeTx ? " · " + sizeTx : "") + "）\n" +
    "关掉页面再打开会自动恢复；导入新表格会直接覆盖它。\n" +
    "存储用 IndexedDB，容量跟着磁盘剩余走，几十万行也放得下。";
  box.innerHTML = '📄 <b>' + esc(c.name) + '</b><span>' + (c.rows || 0) + ' 行 · ' + fmtSavedAt(c.at) + '</span>' +
    '<button id="srcClear" title="清除已保存的表格">✕</button>';
  /* 有 estimate 就补一句可用空间，让人心里有数 */
  try{
    if(navigator.storage && navigator.storage.estimate){
      navigator.storage.estimate().then(est => {
        if(!est || !box.classList.contains("on")) return;
        const free = Math.max(0, (est.quota || 0) - (est.usage || 0));
        box.title = box.title.split("\n可用空间")[0] + "\n可用空间约 " + fmtSize(free) + "（页面存储配额）";
      }).catch(() => {});
    }
  }catch(e){}
}

/* 清除按钮（动态生成，用委托） */
document.addEventListener("click", e => {
  if(!e.target.closest("#srcClear")) return;
  e.preventDefault();
  const snap={rows:ROWS, headers:HEADERS, cols:visibleCols.slice(), filters:colFilters, search:searchText, text:lastTableText, name:lastTableName};
  tableCacheClear();
  ROWS = []; HEADERS = []; visibleCols = [...DEFAULT_COLS];
  filtered = []; colFilters = {}; searchText = ""; page = 1;
  const si = $("searchInput"); if(si) si.value = "";
  const tb = $("tbody"), tf = $("tfoot"), mt = $("mainTable");
  if(tb) tb.innerHTML = "";
  if(tf) tf.innerHTML = "";
  if(mt) mt.classList.add("hidden");
  try{ switchView("detail"); buildColPop(); render(); }catch(err){ console.error(err); }
  try{ window.dispatchEvent(new CustomEvent("board:data-changed",{detail:{reason:"table-clear"}})); }catch(_){}
  toast("已清除保存的表格数据", {kind:"warn", action:{label:"撤销", fn:()=>{
    if(snap.text){ loadCSVText(snap.text, snap.name); toast("已恢复表格",{kind:"ok"}); return; }
    ROWS=snap.rows; HEADERS=snap.headers; visibleCols=snap.cols; colFilters=snap.filters; searchText=snap.search;
    try{ render(); }catch(err){ console.error(err); }
    toast("已恢复表格",{kind:"ok"});
  }}});
});

/* ================= CSV 解析 ================= */
function parseCSV(text){
  if(text.charCodeAt(0)===0xFEFF) text = text.slice(1);
  const rows=[]; let row=[], field="", inQ=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(inQ){
      if(c==='"'){ if(text[i+1]==='"'){field+='"';i++;} else inQ=false; }
      else field+=c;
    }else{
      if(c==='"') inQ=true;
      else if(c===','){ row.push(field); field=""; }
      else if(c==='\n'){ row.push(field); field=""; if(row.length>1||row[0]!=="") rows.push(row); row=[]; }
      else if(c==='\r'){ /* skip */ }
      else field+=c;
    }
  }
  if(field!==""||row.length){ row.push(field); if(row.length>1||row[0]!=="") rows.push(row); }
  return rows;
}
function loadCSVText(text, name, basis){
  const raw = parseCSV(text);
  if(raw.length<2){ toast("文件为空或格式不正确","err"); return; }
  HEADERS = uniqueHeaders(raw[0].map(h=>h.trim()));
  const need = DEFAULT_COLS.filter(c=>c!=="图片");
  const missing = need.filter(c=>!HEADERS.includes(c));
  ROWS = raw.slice(1).map(r=>{
    const o=Object.create(null); HEADERS.forEach((h,i)=>o[h]=String(r[i]??"").trim());
    if(window.__ops) o.日期=window.__ops.dayOf(o)||o.日期;
    for(const col of PCT_COLS) if(Object.hasOwn(o,col)) o[col]=importRate(o[col],o[RATE_BASE[col]],o[SALES_COL]);
    return o;
  }).filter(o=>Object.values(o).some(v=>v!==""));
  // 重置状态
  visibleCols = DEFAULT_COLS.filter(c=>HEADERS.includes(c));
  HEADERS.forEach(h=>{ if(!visibleCols.includes(h) && DEFAULT_COLS.includes(h)) visibleCols.push(h); });
  searchText=""; $("searchInput").value="";
  colFilters={}; sort={...DEFAULT_SORT}; page=1; closeDrawer(); colWidths={}; fixedLayout=false;
  // 重置汇总视图状态
  dateShops=new Set(); updateShopBtn();
  dateLinks=new Set(); updateLinkBtn();
  dateGroup="date"; dateRange={a:"",b:""}; $("dateRangeA").value=""; $("dateRangeB").value="";
  document.querySelectorAll("#dateGroupTabs .vtab").forEach(x=>selectGroupButton(x,x.dataset.g==="date"));
  dateSort={key:"date",dir:-1};
  if(window.syncLinkImages) window.syncLinkImages();
  buildColPop(); render();
  if(viewMode==="sum") renderDateSummary();
  toast(_restoring
    ? `已恢复上次导入的「${name}」：${ROWS.length} 行`
    : `已加载「${name||"内嵌数据"}」：${ROWS.length} 行 × ${HEADERS.length} 列` + (missing.length?`（缺少列：${missing.join("、")}）`:""));
  tableCacheSet(text, name, {basis});
  lastTableText = text; lastTableName = name || "";
  try{ window.dispatchEvent(new CustomEvent("board:data-changed",{detail:{reason:_restoring?"table-restore":"table"}})); }catch(_){}
}

/* ================= 表格导入：CSV / XLSX ================= */
/* 目标字段：利润表所需的列（图片列不参与导入，链接图另有来源） */
const IMP_TARGETS = DEFAULT_COLS.filter(c => c !== "图片");

/* 归一化列名：去空格、去标点、转小写，便于判等 */
function impNorm(s){
  return String(s == null ? "" : s).toLowerCase()
    .replace(/[\s\u3000]/g, "")
    .replace(/[（）()【】\[\]「」《》〈〉:：;,，.。、\-_/\\|%％"'“”‘’*×+]/g, "");
}
/* 拆词：按标点切段，做关键词命中判断 */
function impTokens(s){
  return String(s == null ? "" : s)
    .split(/[\s\u3000（）()【】\[\]:：;,，、\-_/\\|%％]+/)
    .map(impNorm).filter(Boolean);
}

/* ---------- 列自动匹配：先精确，再按关键词重合度打分，贪心分配 ---------- */
function impGuessMap(headers){
  const cols = headers.map((h, i) => ({ i, h: String(h == null ? "" : h), n: impNorm(h) }));
  const pairs = [];
  IMP_TARGETS.forEach((f, fi) => {
    const nf = impNorm(f);
    const tf = impTokens(f);
    const needPct = /占比/.test(f);
    const needRet = /扣退/.test(f);
    const needCost = /成本/.test(f);
    cols.forEach(c => {
      if(c.n===impNorm(dispName(f))){ pairs.push({fi,ci:c.i,sc:100}); return; }
      let sc = 0;
      if (c.n === nf) sc = 100;
      else if (c.n && nf && (c.n.indexOf(nf) >= 0 || nf.indexOf(c.n) >= 0)) sc = 88;
      else {
        let hit = 0;
        tf.forEach(t => { if (t && c.n.indexOf(t) >= 0) hit++; });
        if (hit) sc = Math.round(66 * hit / tf.length);
      }
      if (!sc) return;
      /* 限定词必须对上，否则「经营利润 / 净利润率」「销售金额 / 销售成本」会串 */
      const hasPct = /占比|率/.test(c.h);
      if (needPct && !hasPct) return;
      if (!needPct && hasPct && /利润|毛利|推广/.test(f)) sc -= 30;
      if (needRet && c.n.indexOf("扣退") < 0) return;
      if (needCost && c.n.indexOf("成本") < 0) return;
      if (!needCost && /成本/.test(c.h) && /金额/.test(f)) return;
      if (sc >= 34) pairs.push({ fi, ci: c.i, sc });
    });
  });
  pairs.sort((a, b) => b.sc - a.sc || a.fi - b.fi);
  const map = {}, usedC = new Set(), usedF = new Set();
  pairs.forEach(p => {
    if (usedF.has(p.fi) || usedC.has(p.ci)) return;
    map[IMP_TARGETS[p.fi]] = p.ci;
    usedF.add(p.fi); usedC.add(p.ci);
  });
  return map;
}

/* ---------- 表头行识别：前 30 行里找「字段名最多」的一行 ---------- */
const IMP_KEYS = /日期|店铺|商品|销售|利润|推广|编码|成交|花费|投产/;
function impFindHeader(rows){
  let bi = -1, bs = -1;
  for (let i = 0; i < Math.min(rows.length, 30); i++){
    const r = rows[i] || [];
    let filled = 0, key = 0;
    for (let j = 0; j < r.length; j++){
      const s = String(r[j] == null ? "" : r[j]).trim();
      if (!s) continue;
      filled++;
      if (IMP_KEYS.test(s)) key++;
    }
    const sc = filled + key * 4;
    if (filled >= 3 && key >= 2 && sc > bs){ bs = sc; bi = i; }
  }
  if (bi >= 0) return bi;
  let mi = 0, mv = -1;
  for (let i = 0; i < Math.min(rows.length, 10); i++){
    const n = (rows[i] || []).filter(v => String(v == null ? "" : v).trim()).length;
    if (n > mv){ mv = n; mi = i; }
  }
  return mi;
}

/* ---------- 最小 ZIP 读取：只解析中央目录，按需解压 ---------- */
async function impInflate(u8){
  if (typeof DecompressionStream === "undefined"){
    throw new Error("当前浏览器不支持解压（需要 Chrome 103+），请改用 CSV 导入");
  }
  const st = new Blob([u8]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(st).arrayBuffer());
}
async function impZipOpen(buf){
  const u8 = new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65558); i--){
    if (u8[i] === 0x50 && u8[i+1] === 0x4b && u8[i+2] === 0x05 && u8[i+3] === 0x06){ eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 xlsx（ZIP 结构缺失）；如果是旧版 .xls，请另存为 xlsx 或 csv");
  const total = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const idx = new Map();
  for (let k = 0; k < total; k++){
    if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nlen = dv.getUint16(off + 28, true);
    const elen = dv.getUint16(off + 30, true);
    const clen = dv.getUint16(off + 32, true);
    const lho = dv.getUint32(off + 42, true);
    const name = new TextDecoder("utf-8").decode(u8.subarray(off + 46, off + 46 + nlen));
    if (name && lho + 30 <= u8.length) idx.set(name, { method, csize, lho });
    off += 46 + nlen + elen + clen;
  }
  async function read(name){
    const e = idx.get(name);
    if (!e) return null;
    const lnlen = dv.getUint16(e.lho + 26, true);
    const lelen = dv.getUint16(e.lho + 28, true);
    const start = e.lho + 30 + lnlen + lelen;
    const raw = u8.subarray(start, start + e.csize);
    if (e.method === 0) return raw;
    if (e.method === 8) return await impInflate(raw);
    throw new Error("不支持的压缩方式：" + e.method);
  }
  return { names: Array.from(idx.keys()), read };
}

/* ---------- xlsx 取值工具 ---------- */
function impUnesc(s){
  return String(s == null ? "" : s)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, d) => String.fromCharCode(+d))
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}
function impColIndex(ref){
  let n = 0;
  for (let i = 0; i < ref.length; i++) n = n * 26 + (ref.charCodeAt(i) - 64);
  return n - 1;
}
const IMP_STD_DATE = { 14:1, 15:1, 16:1, 17:1, 18:1, 19:1, 20:1, 21:1, 22:1, 45:1, 46:1, 47:1 };
function impIsDateFmt(id, customs){
  if (IMP_STD_DATE[Number(id)]) return true;
  const c = customs[id];
  if (!c) return false;
  const s = String(c).replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "").replace(/\\/g, "");
  return /[ymd]/i.test(s) && !/^[#0.,%\s]+$/.test(s);
}
function impIsPctFmt(id, customs){
  if (Number(id) === 9 || Number(id) === 10) return true;
  const c = customs[id];
  if (!c) return false;
  const s = String(c).replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "").replace(/\\/g, "");
  return s.indexOf("%") >= 0;
}
function impSerialDate(n, d1904){
  let days = Math.floor(n);
  const frac = n - days;
  const base = d1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(base + days * 86400000);
  if (isNaN(d.getTime()) || d.getUTCFullYear() < 1900) return String(n);
  const p = x => (x < 10 ? "0" : "") + x;
  const date = d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate());
  if (frac > 0.0006){
    const mins = Math.round(frac * 1440);
    return date + " " + p(Math.floor(mins / 60) % 24) + ":" + p(mins % 60);
  }
  return date;
}

/* ---------- 读取 xlsx：返回 [{name, rows}] ---------- */
async function impReadXlsx(buf){
  const zip = await impZipOpen(buf);
  const td = new TextDecoder("utf-8");
  const txt = async n => { const b = await zip.read(n); return b ? td.decode(b) : ""; };

  const wbXml = await txt("xl/workbook.xml");
  if (!wbXml) throw new Error("这个文件里没有 Excel 工作簿结构，可能不是 xlsx");
  const d1904 = /date1904\s*=\s*"(1|true)"/i.test(wbXml);

  /* 共享字符串 */
  const shared = [];
  const ssXml = await txt("xl/sharedStrings.xml");
  if (ssXml){
    const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = re.exec(ssXml))){
      let s = "", tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g, tm;
      while ((tm = tre.exec(m[1]))) s += tm[1];
      shared.push(impUnesc(s));
    }
  }

  /* 样式 → 哪些单元格格式是日期 */
  const dateXf = new Set();
  const pctXf = new Set();
  const stXml = await txt("xl/styles.xml");
  if (stXml){
    const customs = {};
    let m;
    const fre = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
    while ((m = fre.exec(stXml))) customs[m[1]] = impUnesc(m[2]);
    const block = (stXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || "";
    const xre = /<xf\b[^>]*numFmtId="(\d+)"/g;
    let i = 0;
    while ((m = xre.exec(block))){
      if (impIsDateFmt(m[1], customs)) dateXf.add(i);
      else if (impIsPctFmt(m[1], customs)) pctXf.add(i);
      i++;
    }
  }

  /* 工作表清单 */
  const rels = {};
  const relXml = await txt("xl/_rels/workbook.xml.rels");
  if (relXml){
    /* 属性顺序各家不同（openpyxl 就是 Type → Target → Id），所以逐个属性抓 */
    const re = /<Relationship\b([^>]*?)\/?>/g;
    let m;
    while ((m = re.exec(relXml))){
      const id = (m[1].match(/\bId="([^"]+)"/) || [])[1];
      const tg = (m[1].match(/\bTarget="([^"]+)"/) || [])[1];
      if (id && tg) rels[id] = tg;
    }
  }
  const sheets = [];
  let m2;
  const sre = /<sheet\b([^>]*?)\/?>/g;
  while ((m2 = sre.exec(wbXml))){
    const a = m2[1];
    const nm = (a.match(/\bname="([^"]*)"/) || [])[1];
    const rid = (a.match(/\br:id="([^"]+)"/) || [])[1];
    if (nm === undefined) continue;
    let t = rid ? (rels[rid] || "") : "";
    t = t.replace(/^\/?xl\//i, "").replace(/^\//, "");
    sheets.push({ name: impUnesc(nm), path: t ? "xl/" + t : "" });
  }
  if (!sheets.length){
    zip.names.filter(n => /^xl\/worksheets\/[^/]+\.xml$/i.test(n)).sort()
      .forEach((p, i) => sheets.push({ name: "Sheet" + (i + 1), path: p }));
  }

  function cellValue(attrs, inner){
    const t = (attrs.match(/\bt="([^"]+)"/) || [])[1] || "";
    const si = Number((attrs.match(/\bs="(\d+)"/) || [])[1] || 0);
    if (t === "inlineStr"){
      let s = "", re = /<t\b[^>]*>([\s\S]*?)<\/t>/g, mm;
      while ((mm = re.exec(inner))) s += mm[1];
      return impUnesc(s);
    }
    const vm = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
    const raw = vm ? impUnesc(vm[1]) : "";
    if (t === "s"){ const i = Number(raw); return shared[i] === undefined ? "" : shared[i]; }
    if (t === "b") return raw === "1" ? "TRUE" : "FALSE";
    if (t === "e" || t === "str") return raw;
    if (raw === "") return "";
    const num = Number(raw);
    if (!isNaN(num)){
      if (dateXf.has(si)) return impSerialDate(num, d1904);
      /* Excel 里百分比存的是小数（0.4231 + 0.00%），看板按「42.31%」字符串处理，这里转好 */
      if (pctXf.has(si)) return String(Math.round(num * 10000) / 100) + "%";
    }
    return raw;
  }

  async function sheetRows(path){
    const xml = await txt(path);
    if (!xml) return [];
    const rows = [];
    const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(xml))){
      const rIdx = Number((rm[1].match(/\br="(\d+)"/) || [])[1] || 0) || rows.length + 1;
      const cells = [];
      const cellRe = /<c\b([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      while ((cm = cellRe.exec(rm[2]))){
        const attrs = cm[1];
        const ref = (attrs.match(/\br="([A-Z]+)\d+"/i) || [])[1];
        const ci = ref ? impColIndex(ref.toUpperCase()) : cells.length;
        cells[ci] = cellValue(attrs, cm[3] || "");
      }
      const arr = [];
      for (let i = 0; i < cells.length; i++) arr[i] = cells[i] === undefined ? "" : cells[i];
      rows[rIdx - 1] = arr;
    }
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    return rows;
  }

  const out = [];
  for (const s of sheets){
    if (!s.path) continue;
    const rows = await sheetRows(s.path);
    if (rows.length) out.push({ name: s.name, rows });
  }
  return out;
}

/* ---------- 列对应关系记忆 ---------- */
function impMapsLoad(){
  try { return JSON.parse(ST.get("adlog_colmap_v1") || "{}") || {}; } catch (e){ return {}; }
}
function impMapsSave(o){
  try { ST.set("adlog_colmap_v1", JSON.stringify(o)); } catch (e){}
}
function impSig(head){
  return JSON.stringify(head);
}
function savedMapping(head){
  const saved=impMapsLoad()[impSig(head)];
  if(!saved?.map||impSig(saved.headers)!==impSig(head)) return null;
  if(!["日期","店铺款式编码"].every(key=>Object.hasOwn(saved.map,key))) return null;
  return Object.entries(saved.map).every(([col,i])=>IMP_TARGETS.includes(col)&&Number.isInteger(i)&&i>=0&&i<head.length)?saved:null;
}
function uniqueHeaders(names){
  const used=new Set();
  return names.map((name,i)=>{
    const base=name||"列"+(i+1); let label=base,n=1;
    while(used.has(label)) label=base+"_"+(++n);
    used.add(label); return label;
  });
}
// 看板内统一使用百分点。金额齐全时按金额重算；无金额可核对的裸数在映射页选择单位。
function importRate(raw,part,total,unit){
  const base=toNum(total), numerator=toNum(part), n=toNum(raw);
  if(Number.isFinite(base)&&Number.isFinite(numerator)) return base?String(numerator/base*100)+"%":"";
  if(!Number.isFinite(n)) return "";
  if(/[%％]\s*$/.test(String(raw))||n===0||unit==="points") return n+"%";
  return unit==="fraction"?n*100+"%":"";
}
function needsRateUnit(body,map){
  return Object.keys(RATE_BASE).some(c=>map[c]>=0&&body.some(r=>{
    const raw=r[map[c]],n=toNum(raw);
    return Number.isFinite(n)&&n!==0&&!/[%％]\s*$/.test(String(raw))&&
      (!Number.isFinite(toNum(r[map[SALES_COL]]))||!Number.isFinite(toNum(r[map[RATE_BASE[c]]])));
  }));
}
function checkImportCount(actual,expected){
  if(expected!=null&&actual!==Number(expected)) throw new Error(`报表应有 ${expected} 行，实际 ${actual} 行，当前报表已保留`);
}

/* ---------- 列对应弹窗 ---------- */
let impState = null;

function impEnsureModal(){
  if ($("impModal")) return;
  const d = document.createElement("div");
  d.className = "rmodal";
  d.id = "impModal";
  d.setAttribute("role", "dialog");
  d.setAttribute("aria-modal", "true");
  d.innerHTML =
    '<div class="mbox" style="width:780px">' +
      '<div class="mhead"><b>导入表格 · 确认列对应</b><button type="button" class="mclose" id="impClose" aria-label="关闭">✕</button></div>' +
      '<div class="mbody" id="impBody" style="grid-template-columns:1fr;gap:0"></div>' +
      '<div class="mfoot"><span class="mhint" id="impHint"></span>' +
        '<button type="button" class="btn" id="impCancel">取消</button>' +
        '<button type="button" class="btn primary" id="impOk">导入</button></div>' +
    '</div>';
  document.body.appendChild(d);

  const close = () => { d.classList.remove("show"); impState = null; };
  $("impClose").onclick = close;
  $("impCancel").onclick = close;
  d.addEventListener("click", e => { if (e.target === d) close(); });
  $("impOk").onclick = impCommit;
  $("impBody").addEventListener("change", e => {
    const t = e.target;
    if (t.id === "impHdr"){ impRereadHeader(Number(t.value)); return; }
    if (t.id === "impAll"){ impAutoMapAll(); return; }
    if (t.id === "impUnit"){ impState.unit=t.value; impPaintHint(); return; }
    const s = t.closest("select[data-impf]");
    if (!s || !impState) return;
    const f = s.dataset.impf;
    if (s.value === "") delete impState.map[f]; else impState.map[f] = Number(s.value);
    impPaintSample(s.closest("tr"), f);
    impPaintHint();
  });
}

function impPaintSample(tr, f){
  if (!tr || !impState) return;
  const cell = tr.querySelector("td.v");
  if (!cell) return;
  const ci = impState.map[f];
  tr.classList.toggle("miss", !(ci >= 0));
  if (!(ci >= 0)){ cell.innerHTML = "<i>未匹配</i>"; return; }
  const row = impState.body.find(r => String((r || [])[ci] == null ? "" : (r || [])[ci]).trim() !== "") || [];
  const v = String(row[ci] == null ? "" : row[ci]);
  cell.textContent = v.slice(0, 30);
}

function impPaintHint(){
  if (!impState) return;
  const st = impState;
  const got = IMP_TARGETS.filter(f => st.map[f] >= 0).length;
  const miss = IMP_TARGETS.filter(f => !(st.map[f] >= 0));
  let s = "表头第 " + (st.hIdx + 1) + " 行 · 数据 " + st.body.length + " 行 · 已对应 " + got + "/" + IMP_TARGETS.length + " 列";
  const need = ["日期", "店铺款式编码"].filter(f => !(st.map[f] >= 0));
  if (need.length) s += " · 缺少必填：" + need.join("、");
  else if (miss.length) s += " · 未对应：" + miss.map(dispName).join("、");
  const el = $("impHint");
  const unitRow=$("impUnitRow");
  if(unitRow) unitRow.hidden=!needsRateUnit(st.body,st.map);
  el.textContent = s;
  el.classList.toggle("warn", need.length > 0);
}

function impRender(){
  const st = impState;
  if (!st) return;
  const head = st.head;
  const saved = st.remembered;
  const rowsHtml = IMP_TARGETS.map(f => {
    const ci = st.map[f];
    const one = ['<option value="">— 不映射 —</option>']
      .concat(head.map((h, i) => '<option value="' + i + '"' + (ci === i ? " selected" : "") + ">" + esc(h) + "</option>"))
      .join("");
    return '<tr class="' + (ci >= 0 ? "" : "miss") + '">' +
      '<td class="k"><span class="imp-alias">' + esc(dispName(f)) + '</span><span class="imp-raw">' + esc(f) + "</span></td>" +
      '<td class="s"><select data-impf="' + esc(f) + '">' + one + "</select></td>" +
      '<td class="v"><i>未匹配</i></td></tr>';
  }).join("");

  $("impBody").innerHTML =
    '<div class="imp-bar">' +
      '<span class="imp-file" title="' + esc(st.fileName) + '">📄 ' + esc(st.fileName) + (st.sheetName ? " · " + esc(st.sheetName) : "") + "</span>" +
      '<span class="imp-hd">表头在第 <input type="number" id="impHdr" min="1" max="' + st.rows.length + '" value="' + (st.hIdx + 1) + '"> 行</span>' +
      '<button type="button" class="btn ghost" id="impAll">重新自动匹配</button>' +
    "</div>" +
    '<table class="imp-map"><thead><tr><th>看板字段</th><th>文件里的列</th><th>示例值</th></tr></thead><tbody>' + rowsHtml + "</tbody></table>" +
    '<label id="impUnitRow">缺少金额依据的百分比裸数 <select id="impUnit"><option value="">选择报表单位</option><option value="fraction">小数（0.1 表示 10%）</option><option value="points">百分点（10 表示 10%）</option></select></label>' +
    '<label class="imp-rem"><input type="checkbox" id="impKeep" checked> 记住这个文件格式的列对应关系（下次自动套用）</label>';
  $("impUnit").value=st.unit||"";
  IMP_TARGETS.forEach(f => {
    const sel = $("impBody").querySelector('select[data-impf="' + f.replace(/"/g, '\\"') + '"]');
    if (sel) impPaintSample(sel.closest("tr"), f);
  });
  impPaintHint();
}

function impAutoMapAll(){
  if (!impState) return;
  impState.map = impGuessMap(impState.head);
  impRender();
}

function impRereadHeader(v){
  if (!impState) return;
  const n = Math.max(1, Math.min(impState.rows.length, Number(v) || 1));
  impState.hIdx = n - 1;
  const t = impTableOf(impState.rows, impState.hIdx);
  impState.head = t.head;
  impState.body = t.body;
  const saved = savedMapping(t.head);
  impState.unit=saved?.unit||"";
  impState.remembered = !!(saved && saved.map);
  impState.map = (saved && saved.map) || impGuessMap(t.head);
  Object.keys(impState.map).forEach(k => { const i = impState.map[k]; if (!(i >= 0 && i < t.head.length)) delete impState.map[k]; });
  impRender();
}

function impTableOf(rows, hIdx){
  const raw = (rows[hIdx] || []).map(v => String(v == null ? "" : v).trim());
  const head = raw.map((v, i) => v || ("列" + (i + 1)));
  const body = rows.slice(hIdx + 1).filter(r => (r || []).some(v => String(v == null ? "" : v).trim() !== ""));
  return { head, body };
}

function impOpenTable(fileName, rows, sheetName, auto, expectedCount, basis){
  impEnsureModal();
  const hIdx = impFindHeader(rows);
  const t = impTableOf(rows, hIdx);
  checkImportCount(t.body.length,expectedCount);
  const saved = savedMapping(t.head);
  let map = (saved && saved.map) ? Object.assign({}, saved.map) : impGuessMap(t.head);
  Object.keys(map).forEach(k => { const i = map[k]; if (!(i >= 0 && i < t.head.length)) delete map[k]; });
  impState = { basis, fileName: fileName || "表格", sheetName: sheetName || "", rows, hIdx, head: t.head, body: t.body, map, unit:saved?.unit||"", expectedCount, remembered: !!saved };
  if (auto && saved && (impState.unit||!needsRateUnit(t.body,map))) return impCommit();
  impRender();
  $("impModal").classList.add("show");
}

const impCsvCell = v => {
  const s = String(v == null ? "" : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

function impCommit(){
  const st = impState;
  if (!st) return;
  const picks = IMP_TARGETS.filter(f => st.map[f] >= 0).map(f => ({ f, c: st.map[f] }));
  const need = ["日期", "店铺款式编码"].filter(f => !picks.some(p => p.f === f));
  if (need.length){ toast("还需要对应「" + need.join("」「") + "」才能导入"); return; }
  if(needsRateUnit(st.body,st.map)&&!st.unit){ toast("请选择百分比裸数的单位"); return; }
  try{ checkImportCount(st.body.length,st.expectedCount); }catch(error){ toast(error.message,"err"); return; }
  const used=new Set(picks.map(p=>p.c));
  st.head.forEach((f,c)=>{ if(!used.has(c)) picks.push({f,c}); });
  const names=uniqueHeaders(picks.map(p=>p.f));
  const lines=[names.map(impCsvCell).join(",")];
  for(const row of st.body){
    const cells=picks.map(({f,c})=>st.map[f]===c&&PCT_COLS.has(f)?importRate(row[c],row[st.map[RATE_BASE[f]]],row[st.map[SALES_COL]],st.unit):row[c]);
    lines.push(cells.map(impCsvCell).join(","));
  }
  const csv=lines.join("\r\n");
  if ($("impKeep") && $("impKeep").checked){
    const all = impMapsLoad();
    all[impSig(st.head)] = { headers:st.head, map: st.map, unit:st.unit, at: Date.now(), name: st.fileName };
    impMapsSave(all);
  }
  const name = st.fileName;
  $("impModal").classList.remove("show");
  impState = null;
  loadCSVText(csv, name, st.basis);
  return true;
}

/* ---------- 一入口：按扩展名分流 ---------- */
/* 三个阶段之间让出一次主线程，进度文字才画得出来（解析是同步的，会卡住渲染） */
const impYield = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
async function impHandleBuffer(name, buf, opts){
  const nm = String(name || "");
  progress.start("正在读取文件…");
  try {
    await impYield();
    if (/\.(xlsx|xlsm)$/i.test(nm)){
      progress.update({ text: "正在解析表格…", total: null });
      await impYield();
      const sheets = await impReadXlsx(buf);
      if (!sheets.length) throw new Error("文件里没有可读的工作表");
      const s = sheets.find(x => x.rows.length > 1) || sheets[0];
      progress.update({ text: "正在整理数据…", total: null });
      await impYield();
      if(opts?.stale?.()) return;
      return impOpenTable(nm, s.rows, s.name, !!opts?.auto, opts?.expectedCount, opts?.basis);
    }
    progress.update({ text: "正在解析表格…", total: null });
    await impYield();
    /* 文本类（csv/txt）：UTF-8 优先，出现乱码再按 GBK 解一次 */
    let text = new TextDecoder("utf-8").decode(buf);
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    if (/\uFFFD/.test(text.slice(0, 3000))){
      try { text = new TextDecoder("gbk").decode(buf); } catch (e){}
    }
    const raw = parseCSV(text);
    if (raw.length < 2) throw new Error("文件为空或格式不正确");
    const head = (raw[0] || []).map(h => String(h == null ? "" : h).trim());
    progress.update({ text: "正在整理数据…", total: null });
    await impYield();
    if(opts?.stale?.()) return;
    if (IMP_TARGETS.every(f => head.includes(f))){
      const table=impTableOf(raw,0);
      checkImportCount(table.body.length,opts?.expectedCount);
      if(!needsRateUnit(table.body,Object.fromEntries(IMP_TARGETS.map(f=>[f,head.indexOf(f)])))){ loadCSVText(text,nm||"CSV",opts?.basis); return true; }
    }
    return impOpenTable(nm, raw, "", !!opts?.auto, opts?.expectedCount, opts?.basis);
  } finally {
    progress.end();
  }
}

async function impHandleFile(file){
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    await impHandleBuffer(file.name, buf);
  } catch (e){
    console.error(e);
    toast("读取失败：" + ((e && e.message) || e),"err");
  }
}

window.__imp = { file: impHandleFile, buffer: impHandleBuffer, open: impOpenTable };

/* ================= 一键抓取（聚水潭利润报表 · 接口直连） ================= */
/* 分工：
 *   界面与条件拼装在这里；开页面、发请求、取文件交给后台（bg.js）+ 页面脚本（jst.js）。
 *   条件结构照抄聚水潭页面的真实请求（2026-11-23 取证），字段顺序也保持一致。
 *   条件里存的是「语义 + 具体日期」，日期在点下按钮那一刻才换算，明天再点就是新的一天。
 */
const JST_KEY = "adlog_jst_v1";
const JST_FILE_KEY = "adledger_jst_file_v1";
const jstTempKey = runId => JST_FILE_KEY + ":" + encodeURIComponent(runId);
const JST_DATES = [["last7","近7天"],["last14","近14天"],["last30","近30天"],["cm","本月"],["lm","上月"],["custom","自定义"]];
/* 订单时间类型：对应页面上的下拉框，后端只看 dateFld 这一个值
 *   支付时间 pay_date（聚水潭默认）／发货时间 send_date（与开放接口 order 的 send_date 同名） */
const JST_TIMES = [["pay_date","支付时间"],["send_date","发货时间"]];
const JST_TIME_DESC = {
  pay_date: "按订单支付时间归期：预售、跨月发货的订单算在付款那天，和聚水潭默认口径一致。",
  send_date: "按订单发货时间归期：还没发货的订单不计入，退款/换货按发货日归期，适合看真实出库带来的利润。"
};
let JSTUI = { shops: [], picked: new Set(), presetId: "", dateMode: "last7", timeType: "pay_date", from: "", to: "", busy: false, q: "" };

function jstExt(){ try { return !!(window.chrome && chrome.runtime && chrome.runtime.id); } catch (e){ return false; } }
function jstCfg(){
  try {
    const o = JSON.parse(ST.get(JST_KEY) || "{}") || {};
    if (!Array.isArray(o.presets)) o.presets = [];
    return o;
  } catch (e){ return { presets: [] }; }
}
function jstCfgSave(o){ try { ST.set(JST_KEY, JSON.stringify(o)); } catch (e){} }
function jstPad(n){ return (n < 10 ? "0" : "") + n; }
function jstD(d){ return d.getFullYear() + "-" + jstPad(d.getMonth() + 1) + "-" + jstPad(d.getDate()); }

/* 近 N 天按「今天往前推」算：8 号点近 7 天 = 1 号~7 号，和聚水潭的「7天」口径一致 */
function jstRange(mode, from, to){
  const now = new Date(Date.now()+8*3600000);
  const t0 = new Date(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate());
  const day = n => { const d = new Date(t0); d.setDate(d.getDate() + n); return d; };
  if (mode === "custom") return { a: from || jstD(day(-7)), b: to || jstD(day(-1)) };
  let a, b;
  if (mode === "last14"){ a = day(-14); b = day(-1); }
  else if (mode === "last30"){ a = day(-30); b = day(-1); }
  else if (mode === "cm"){ a = new Date(t0.getFullYear(), t0.getMonth(), 1); b = day(-1); }
  else if (mode === "lm"){ a = new Date(t0.getFullYear(), t0.getMonth() - 1, 1); b = new Date(t0.getFullYear(), t0.getMonth(), 0); }
  else { a = day(-7); b = day(-1); }
  let A = jstD(a), B = jstD(b);
  if (B < A) B = A;                       /* 月初第一天点「本月」时不留反向区间 */
  return { a: A, b: B };
}

/* 报表条件：字段与取值都照搬页面请求，空筛选项也要留着（后端按固定结构解析） */
function jstCond(p){
  const r = jstRange(p.dateMode, p.from, p.to);
  const s = new Date(r.a + "T00:00:00+08:00");
  const e = new Date(r.b + "T23:59:59.999+08:00");
  return {
    seachType: 0,
    combineDate: [s.toISOString(), e.toISOString()],
    dateFld: p.timeType || "pay_date",
    returnDateType: "cmf",
    shop: p.shops.slice(),
    act: [],
    groupByType: "shop_i_id",
    groupList: ["shop_id", "datevalue", "shop_i_id"],
    effective: "nosplit",
    isShowOnlineSkuName: true,
    backGoodsType: 0,
    splitCombine: true,
    isShowOtherPromotion: true,
    wmsCoidList: [],
    buIdList: [],
    drpCoidtos: [],
    skuIn: { type: "anyonesku", values: [], select: "in" },
    skuOut: { type: "anyonesku", values: [], select: "out" },
    labelIn: { type: "anyonelabel", values: [], select: "in" },
    labelout: { type: "anyonelabel", values: [], select: "out" },
    creatorList: [],
    cusIdList: [],
    skuLabelIn: { type: "anyoneskulabel", values: [], select: "in" },
    skuLabelOut: { type: "anyoneskulabel", values: [], select: "out" },
    brands: [],
    categorys: [],
    vcNames: [],
    goodsCostGroup: { skuCostAmountSearchType: { value: 2, label: "按固定值搜索商品成本" }, value: "", values: ["", ""] },
    onlineSkuName: "",
    beginDate: r.a,
    endDate: r.b,
    skuGroup: "shop_i_id",
    orderType: [],
    skuCostAmountSearchType: 2,
    skuCostAmountList: [],
    isUseCustomizeRate: false,
    isOL: true,
    indexPerferUnType: "pfskuprofit_performance_report",
    isCrossBorder: false
  };
}

function jstStatus(text, kind){
  const el = $("jstHint");
  if (!el) return;
  el.textContent = text || "";
  el.className = "mhint" + (kind === "err" ? " warn" : kind === "ok" ? " ok" : "");
}
function jstBusy(on){
  JSTUI.busy = !!on;
  const b = $("jstGo");
  if (b){ b.disabled = !!on; b.textContent = on ? "抓取中…" : "开始抓取并导入"; }
}
/* 每次抓取一个令牌。取消时令牌自增，进行中的那次 await 一落地就发现自己过期，直接安静退出，
 * 不会再写状态、弹成功/失败提示，也不会再去取文件。 */
let JST_RUN = 0;
let JST_ACTIVE_ID = "";
function jstCancelRun(){
  if (!JSTUI.busy) return false;
  JST_RUN++;
  const runId = JST_ACTIVE_ID;
  JST_ACTIVE_ID = "";
  try { const p = chrome.runtime.sendMessage({ type: "jst:abort", runId:runId }); if (p && p.catch) p.catch(()=>{}); } catch(e){}
  if (runId) chrome.storage.local.remove(jstTempKey(runId)).catch(() => {});
  jstBusy(false);
  progress.end();
  jstStatus("已取消抓取");
  toast("已取消抓取", { kind: "warn" });
  return true;
}

/* ---------- 界面 ---------- */
function jstEnsureModal(){
  if ($("jstModal")) return;
  const d = document.createElement("div");
  d.className = "rmodal";
  d.id = "jstModal";
  d.setAttribute("role", "dialog");
  d.setAttribute("aria-modal", "true");
  d.innerHTML =
    '<div class="mbox">' +
      '<div class="mhead"><b>⚡ 一键抓取 · 聚水潭利润报表</b><button type="button" class="mclose" id="jstClose" aria-label="关闭">✕</button></div>' +
      '<div class="mbody">' +
        '<div class="jstrow"><span class="lbl">预设</span><select id="jstPreset"></select>' +
          '<button type="button" class="btn ghost" id="jstPSave" title="把当前店铺和时间存回选中的预设">保存</button>' +
          '<button type="button" class="btn ghost" id="jstPAs">另存为…</button>' +
          '<button type="button" class="btn ghost" id="jstPDel">删除</button>' +
          '<span class="mhint" id="jstPHint"></span></div>' +
        '<div class="jstrow hidden" id="jstNameRow"><span class="lbl">名称</span>' +
          '<input type="text" id="jstName" maxlength="24" placeholder="例如：主力店铺 · 近7天">' +
          '<button type="button" class="btn primary" id="jstNameOk">建立</button></div>' +
        '<div class="jstsec">' +
          '<div class="jstsh"><b>🏪 店铺</b><span class="hint" id="jstShopCnt"></span>' +
            '<input type="text" id="jstShopQ" placeholder="搜索店铺 / 平台">' +
            '<button type="button" class="btn ghost" id="jstShopAll">全选</button>' +
            '<button type="button" class="btn ghost" id="jstShopNone">清空</button>' +
            '<button type="button" class="btn ghost" id="jstShopRefresh">刷新</button></div>' +
          '<div class="jstshops" id="jstShops"></div>' +
        '</div>' +
        '<div class="jstsec">' +
          '<div class="jstsh"><b>📅 时间范围</b><span class="jstchips" id="jstDates"></span></div>' +
          '<div class="jstdate" id="jstCustomRow"><span>自定义</span><input type="date" id="jstFrom"><span>~</span><input type="date" id="jstTo"></div>' +
          '<div class="jstsh mt"><b>🕒 订单时间</b><span class="jstchips" id="jstTimes"></span></div>' +
          '<div class="jsthint" id="jstTimeHint"></div>' +
        '</div>' +
      '</div>' +
      '<div class="mfoot"><span class="mhint" id="jstHint">只用你已登录的聚水潭账号取数，不上传任何信息</span>' +
        '<button type="button" class="btn" id="jstCancel">取消</button>' +
        '<button type="button" class="btn primary" id="jstGo">开始抓取并导入</button></div>' +
    '</div>';
  document.body.appendChild(d);

  /* 抓取进行中点「取消 / ✕ / 遮罩」等于取消这次抓取：既关窗，也把后台跑批和进度胶囊一起收掉 */
  const close = () => {
    if (JSTUI.busy) jstCancelRun();
    d.classList.remove("show");
  };
  $("jstClose").onclick = close;
  $("jstCancel").onclick = close;
  d.addEventListener("click", e => { if (e.target === d) close(); });
  $("jstGo").onclick = jstGo;
  $("jstShopRefresh").onclick = () => jstLoadShops(true);
  $("jstShopAll").onclick = () => { jstShopsNow().forEach(s => JSTUI.picked.add(s.id)); jstPaintShops(); };
  $("jstShopNone").onclick = () => { JSTUI.picked.clear(); jstPaintShops(); };
  $("jstShopQ").oninput = e => { JSTUI.q = e.target.value || ""; jstPaintShops(); };
  $("jstShops").addEventListener("change", e => {
    const t = e.target;
    if (!t || !t.dataset || !t.dataset.jstshop) return;
    const id = Number(t.dataset.jstshop);
    if (t.checked) JSTUI.picked.add(id); else JSTUI.picked.delete(id);
    jstPaintShopCnt();
  });
  $("jstDates").addEventListener("click", e => {
    const b = e.target.closest ? e.target.closest("[data-jstdate]") : null;
    if (!b) return;
    JSTUI.dateMode = b.dataset.jstdate;
    const r = jstRange(JSTUI.dateMode, $("jstFrom").value, $("jstTo").value);
    $("jstFrom").value = r.a;
    $("jstTo").value = r.b;
    jstPaintDates();
  });
  $("jstFrom").onchange = $("jstTo").onchange = () => { JSTUI.dateMode = "custom"; jstPaintDates(); };
  $("jstTimes").addEventListener("click", e => {
    const b = e.target.closest ? e.target.closest("[data-jsttime]") : null;
    if (!b) return;
    JSTUI.timeType = b.dataset.jsttime === "send_date" ? "send_date" : "pay_date";
    const c = jstCfg();
    c.lastTime = JSTUI.timeType;
    jstCfgSave(c);
    jstPaintTimes();
  });
  $("jstPreset").onchange = e => jstApplyPreset(e.target.value);
  $("jstPSave").onclick = () => jstSavePreset(false);
  $("jstPAs").onclick = () => {
    const row = $("jstNameRow");
    row.classList.remove("hidden");
    $("jstName").value = "预设 " + jstD(new Date());
    $("jstName").focus();
    $("jstName").select();
  };
  $("jstNameOk").onclick = () => jstSavePreset(true);
  $("jstName").onkeydown = e => { if (e.key === "Enter") jstSavePreset(true); };
  $("jstPDel").onclick = jstDelPreset;
}

function jstShopsNow(){
  const q = (JSTUI.q || "").trim().toLowerCase();
  if (!q) return JSTUI.shops;
  return JSTUI.shops.filter(s => (s.name || "").toLowerCase().includes(q) || (s.site || "").toLowerCase().includes(q));
}

function jstPaintShopCnt(){
  const el = $("jstShopCnt");
  if (el) el.textContent = JSTUI.picked.size ? ("已选 " + JSTUI.picked.size + " 个") : "未选";
}

function jstPaintShops(){
  const box = $("jstShops");
  if (!box) return;
  const list = jstShopsNow();
  if (!JSTUI.shops.length){
    box.innerHTML = '<div class="jsthint">还没有店铺清单。点「刷新」从聚水潭拉一次（需要浏览器里已登录聚水潭）。</div>';
  } else if (!list.length){
    box.innerHTML = '<div class="jsthint">没有匹配「' + esc(JSTUI.q) + '」的店铺。</div>';
  } else {
    const groups = {};
    list.forEach(s => { const k = s.site || "其他"; (groups[k] = groups[k] || []).push(s); });
    let html = "";
    Object.keys(groups).forEach(g => {
      const arr = groups[g];
      html += '<div class="jstg"><div class="jstgh">' + esc(g) + '（' + arr.length + '）</div><div class="jstgitems">';
      arr.forEach(s => {
        html += '<label class="jsti" title="' + esc(s.name) + '"><input type="checkbox" data-jstshop="' + Number(s.id) + '"' +
          (JSTUI.picked.has(Number(s.id)) ? " checked" : "") + '>' + esc(s.name) + '</label>';
      });
      html += '</div></div>';
    });
    box.innerHTML = html;
  }
  jstPaintShopCnt();
}

function jstPaintDates(){
  const box = $("jstDates");
  if (box){
    box.innerHTML = JST_DATES.map(d =>
      '<button type="button" class="btn ghost' + (JSTUI.dateMode === d[0] ? " on" : "") + '" data-jstdate="' + d[0] + '">' + d[1] + '</button>'
    ).join("");
  }
  const r = jstRange(JSTUI.dateMode, JSTUI.from, JSTUI.to);
  JSTUI.from = r.a; JSTUI.to = r.b;
  if ($("jstFrom")) $("jstFrom").value = r.a;
  if ($("jstTo")) $("jstTo").value = r.b;
}

function jstPaintTimes(){
  const box = $("jstTimes");
  if (box){
    box.innerHTML = JST_TIMES.map(t =>
      '<button type="button" class="btn ghost' + (JSTUI.timeType === t[0] ? " on" : "") + '" data-jsttime="' + t[0] + '">' + t[1] + '</button>'
    ).join("");
  }
  const h = $("jstTimeHint");
  if (h) h.textContent = JST_TIME_DESC[JSTUI.timeType] || JST_TIME_DESC.pay_date;
}

function jstPaintPresets(){
  const sel = $("jstPreset");
  if (!sel) return;
  const c = jstCfg();
  sel.innerHTML = '<option value="">（临时条件，未保存）</option>' + c.presets.map(p =>
    '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>'
  ).join("");
  sel.value = JSTUI.presetId || "";
  const cur = c.presets.filter(p => p.id === JSTUI.presetId)[0];
  const h = $("jstPHint");
  if (h) h.textContent = cur ? ("店铺 " + (cur.shops || []).length + " 个 · " + (cur.timeType === "send_date" ? "按发货时间" : "按支付时间") + " · 更新于 " + new Date(cur.at || Date.now()).toLocaleDateString("zh-CN")) : "选一个预设，或直接调好条件后「另存为」";
}

function jstApplyPreset(id){
  const c = jstCfg();
  const p = c.presets.filter(x => x.id === id)[0];
  JSTUI.presetId = p ? p.id : "";
  if (p){
    JSTUI.picked = new Set((p.shops || []).map(Number).filter(Boolean));
    JSTUI.dateMode = p.dateMode || "last7";
    JSTUI.timeType = p.timeType === "send_date" ? "send_date" : "pay_date";
    JSTUI.from = p.from || "";
    JSTUI.to = p.to || "";
  }
  c.last = JSTUI.presetId;
  jstCfgSave(c);
  jstPaintShops();
  jstPaintDates();
  jstPaintTimes();
  jstPaintPresets();
}

function jstSavePreset(asNew){
  const c = jstCfg();
  const shops = Array.from(JSTUI.picked);
  if (!shops.length){ toast("先选至少一个店铺","warn"); return; }
  if (asNew){
    const name = ($("jstName") && $("jstName").value || "").trim();
    if (!name){ toast("给预设起个名字","warn"); return; }
    const item = { id: "p" + Date.now().toString(36), name: name.slice(0, 24), shops: shops, dateMode: JSTUI.dateMode, timeType: JSTUI.timeType, from: JSTUI.from, to: JSTUI.to, at: Date.now() };
    c.presets.push(item);
    JSTUI.presetId = item.id;
    $("jstNameRow").classList.add("hidden");
  } else {
    const item = c.presets.filter(p => p.id === JSTUI.presetId)[0];
    if (!item){ jstSavePreset(true); return; }
    item.shops = shops;
    item.dateMode = JSTUI.dateMode;
    item.timeType = JSTUI.timeType;
    item.from = JSTUI.from;
    item.to = JSTUI.to;
    item.at = Date.now();
  }
  c.last = JSTUI.presetId;
  jstCfgSave(c);
  jstPaintPresets();
  toast("预设已保存");
}

function jstDelPreset(){
  const c = jstCfg();
  const item = c.presets.filter(p => p.id === JSTUI.presetId)[0];
  if (!item){ toast("还没选中预设"); return; }
  c.presets = c.presets.filter(p => p.id !== item.id);
  if (c.last === item.id) c.last = "";
  JSTUI.presetId = "";
  jstCfgSave(c);
  jstPaintPresets();
  toast("已删除预设「" + item.name + "」","warn");
}

/* ---------- 取数与执行 ---------- */
async function jstLoadShops(force){
  if (!jstExt()) return;
  const c = jstCfg();
  if (!force && c.shopCache && Array.isArray(c.shopCache.list) && c.shopCache.list.length){
    JSTUI.shops = c.shopCache.list;
    if (!JSTUI.picked.size) JSTUI.shops.forEach(s => JSTUI.picked.add(Number(s.id)));
    jstPaintShops();
    return;
  }
  const box = $("jstShops");
  if (box) box.innerHTML = '<div class="jsthint">正在从聚水潭获取店铺清单…（没开报表页会自动在后台开一个）</div>';
  try {
    const r = await chrome.runtime.sendMessage({ type: "jst:shops" });
    if (!r || !r.ok) throw new Error((r && r.msg) || "获取失败");
    JSTUI.shops = r.shops || [];
    const c2 = jstCfg();
    c2.shopCache = { at: Date.now(), list: JSTUI.shops };
    jstCfgSave(c2);
    if (!JSTUI.picked.size) JSTUI.shops.forEach(s => JSTUI.picked.add(Number(s.id)));
    jstPaintShops();
  } catch (e){
    if (box) box.innerHTML = '<div class="jsthint">获取店铺失败：' + esc((e && e.message) || e) + '</div>';
  }
}

async function jstGo(){
  if (JSTUI.busy) return;
  const shops = Array.from(JSTUI.picked).filter(Boolean);
  if (!shops.length){ jstStatus("先选至少一个店铺", "err"); return; }
  const r0 = jstRange(JSTUI.dateMode, JSTUI.from, JSTUI.to);
  const run = ++JST_RUN;
  const runId = crypto.randomUUID();
  const runStarted = performance.now();
  JST_ACTIVE_ID = runId;
  const stale = () => run !== JST_RUN;
  let diagnosticOutcome = "failed", diagnosticError = "", stagedReadElapsedMs = null, decodeElapsedMs = null, importElapsedMs = null;
  jstBusy(true);
  jstStatus("正在连接聚水潭…");
  progress.start("正在抓取");
  try {
    const cond = jstCond({ shops: shops, dateMode: JSTUI.dateMode, from: r0.a, to: r0.b, timeType: JSTUI.timeType });
    const basis=cond.dateFld==="send_date"?"发货时间":"支付时间";
    const r = await chrome.runtime.sendMessage({ type: "jst:run", condition: cond, runId:runId });
    if (stale()) return;
    if (!r || !r.ok) throw new Error((r && r.msg) || "执行失败");
    if (r.runId !== runId) throw new Error("抓取任务编号不匹配，请重试");
    jstStatus("已按" + (JSTUI.timeType === "send_date" ? "发货" : "支付") + "时间生成 " + r.count + " 行，正在取回文件…");
    const fileKey = jstTempKey(runId);
    const stagedReadStarted=performance.now();
    const box = (await chrome.storage.local.get(fileKey))[fileKey];
    stagedReadElapsedMs=Math.round(performance.now()-stagedReadStarted);
    if (stale()) return;
    if (!box || box.runId!==runId || box.name!==r.name || Number(box.count)!==Number(r.count)) throw new Error("暂存报表与本次抓取不匹配，请重试");
    await chrome.storage.local.remove(fileKey).catch(() => {});
    if (stale()) return;
    let imported;
    if (box.kind === "rows" && Array.isArray(box.rows)){
      /* 直接取数通道：已经是二维表，跳过文件解析 */
      jstStatus("正在导入 " + (box.rows.length - 1) + " 行…");
      const importStarted=performance.now();
      imported=impOpenTable(box.name || "聚水潭报表.csv", box.rows, "", true, r.count, basis);
      importElapsedMs=Math.round(performance.now()-importStarted);
    } else {
      if (!box.b64) throw new Error("文件没有落到本地，请重试");
      const decodeStarted=performance.now();
      const bin = atob(box.b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      decodeElapsedMs=Math.round(performance.now()-decodeStarted);
      jstStatus("正在解析并导入 " + Math.round(u8.length / 1024) + "KB…");
      const importStarted=performance.now();
      imported=await impHandleBuffer(box.name || r.name || "聚水潭导出.xlsx", u8.buffer, { auto: true, expectedCount:r.count, stale, basis });
      importElapsedMs=Math.round(performance.now()-importStarted);
    }
    if (stale()) return;
    if(!imported){ diagnosticOutcome="needs_mapping"; $("jstModal").classList.remove("show"); toast("已取回报表，请确认列对应后导入"); return; }
    diagnosticOutcome="imported";
    jstStatus("完成：" + r.count + " 行已导入", "ok");
    toast(`抓取完成，共 ${Number(r.count).toLocaleString()} 行`,{kind:"ok"});
    setTimeout(() => { const m = $("jstModal"); if (m) m.classList.remove("show"); }, 700);
  } catch (e){
    /* 已经点过取消：错误提示统一由 jstCancelRun 给过，这里不要再报一次 */
    if (stale()) return;
    console.error(e);
    const msg = String((e && e.message) || e);
    diagnosticError=msg;
    /* 文件取不回来但已经交给浏览器下载了：这不是失败，只是慢一步 */
    if (/已改用浏览器下载/.test(msg)) jstStatus(msg);
    else { jstStatus("失败：" + msg, "err"); toast("抓取失败：" + msg, {kind:"err"}); }
  } finally {
    /* 取消时 jstCancelRun 已经恢复过按钮并收掉胶囊；若期间又开了新一轮，也不要动它的状态 */
    if (run === JST_RUN){
      try {
        await chrome.runtime.sendMessage({type:"jst:result",runId:runId,result:{outcome:diagnosticOutcome,elapsedMs:Math.round(performance.now()-runStarted),stagedReadElapsedMs,decodeElapsedMs,importElapsedMs,error:diagnosticError}});
      } catch (_) {}
      JST_ACTIVE_ID = ""; jstBusy(false); progress.end();
    }
  }
}

function jstOpen(){
  jstEnsureModal();
  const c = jstCfg();
  if (c.last && !JSTUI.presetId) JSTUI.presetId = c.last;
  jstPaintPresets();
  if (JSTUI.presetId) jstApplyPreset(JSTUI.presetId);
  else if (c.lastTime) JSTUI.timeType = c.lastTime === "send_date" ? "send_date" : "pay_date";
  jstPaintDates();
  jstPaintTimes();
  jstPaintShops();
  jstStatus("只用你已登录的聚水潭账号取数，不上传任何信息");
  $("jstModal").classList.add("show");
  jstLoadShops(false);
}

/* 只在扩展环境露出入口；单文件版本没有后台，按钮直接不显示 */
(function jstBoot(){
  const btn = $("btnJst");
  if (!btn) return;
  if (!jstExt()){ btn.style.display = "none"; const ec=$("emptyJst"); if(ec) ec.classList.add("hidden"); return; }
  btn.style.display = "";
  btn.onclick = jstOpen;
  try {
    chrome.runtime.onMessage.addListener(function (m){
      if (!m || m.type !== "jst:progress") return;
      if (JSTUI.busy && m.runId !== JST_ACTIVE_ID) return;
      if (!JSTUI.busy && m.runId) return;
      if ($("jstModal") && $("jstModal").classList.contains("show")) jstStatus(m.text);
      if (!JSTUI.busy) return;
      if (m.total != null) progress.update({ done: m.done, total: m.total, text: m.text });
      else progress.update({ text: m.text, total: null });
    });
  } catch (e){}
})();

/* ================= 工具 ================= */
/* 进度胶囊：同一时间只有一个；start() 后等 300ms 才显示，短操作不会闪一下 */
const progress=(function(){
  const box=$("prog"), txt=$("progText"), bar=$("progBar");
  const fill=bar?bar.querySelector("i"):null;
  let timer=null, visible=false;
  function place(){
    if(!box) return;
    const t=document.querySelector(".toast.show");
    if(t){
      const r=t.getBoundingClientRect();
      box.style.bottom=Math.max(24,Math.round(innerHeight-r.top+8))+"px";
    }else box.style.bottom="24px";
  }
  function show(){ if(!box) return; visible=true; box.hidden=false; place(); }
  function hide(){ visible=false; if(box) box.hidden=true; }
  return {
    start(text){
      if(txt) txt.textContent=text||"正在处理…";
      if(bar) bar.classList.add("indet");
      if(fill) fill.style.width="35%";
      if(timer){ clearTimeout(timer); timer=null; }
      if(visible) place();
      else timer=setTimeout(()=>{ timer=null; show(); },300);
    },
    update(o){
      o=o||{};
      if(o.text!=null&&txt) txt.textContent=o.text;
      const total=o.total==null?null:Number(o.total);
      const done=Number(o.done)||0;
      if(bar&&fill){
        if(total&&total>0){ bar.classList.remove("indet"); fill.style.width=Math.max(0,Math.min(100,done/total*100))+"%"; }
        else { bar.classList.add("indet"); fill.style.width="35%"; }
      }
      if(visible) place();
    },
    end(){
      if(timer){ clearTimeout(timer); timer=null; }
      hide();
    }
  };
})();
function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m])); }
function isDateStr(v){ return /^\d{4}-\d{1,2}(-\d{1,2})?/.test(String(v).trim()); }
/* 通用比较器：日期列强制按字符串比较，避免 parseFloat 把 "2026-11-04" 截成 2026 导致同年日期全相等 */
function cmpValues(col,va,vb,dir,forceNum){
  va=String(va==null?"":va).trim(); vb=String(vb==null?"":vb).trim();
  if(!(forceNum||MONEY_COLS.has(col)||PCT_COLS.has(col))&&isDateStr(va)&&isDateStr(vb)){
    return va<vb?-dir:va>vb?dir:0;
  }
  const na=toNum(va), nb=toNum(vb);
  if(forceNum||MONEY_COLS.has(col)||PCT_COLS.has(col)||(!isNaN(na)&&!isNaN(nb)&&va!==""&&vb!=="")){
    if(!isNaN(na)&&!isNaN(nb)) return (na-nb)*dir;
    if(isNaN(na)) return 1; if(isNaN(nb)) return -1;
  }
  return va.localeCompare(vb,"zh")*dir;
}

/* ================= 汇总 ================= */
function computeTotals(rows){
  const t={count:rows.length,valid:{}};
  for(const [key,col] of [["sm",SALES_COL],["sc","商品销售数据-商品销售成本(扣退)"],["pf","利润-经营利润"],["gl","利润-毛利额"],["ad","利润-其中：推广费"]]){
    let sum=0, valid=0;
    for(const row of rows){ const n=toNum(row[col]); if(Number.isFinite(n)){ sum+=n; valid++; } }
    t.valid[key]=valid; t[key]=valid&&valid===rows.length?sum:NaN;
  }
  return t;
}
function totalCell(col, t){
  switch(col){
    case "商品销售数据-商品销售金额(扣退)": return fmtMoney(t.sm);
    case "商品销售数据-商品销售成本(扣退)": return fmtMoney(t.sc);
    case "利润-经营利润": return `<span class="${t.pf>=0?"pos":"neg"}">${fmtMoney(t.pf)}</span>`;
    case "利润-毛利额": return `<span class="${t.gl>=0?"pos":"neg"}">${fmtMoney(t.gl)}</span>`;
    case "利润-其中：推广费": return fmtMoney(t.ad);
    case "经营利润-占比": return t.sm? fmtPct(t.pf/t.sm*100) : "—";
    case "毛利额-占比": return t.sm? fmtPct(t.gl/t.sm*100) : "—";
    case "其中：推广费-占比": return t.sm? fmtPct(t.ad/t.sm*100) : "—";
    default: return "";
  }
}
function toNum(v){ if(window.__ops) return window.__ops.number(String(v??'').replace(/[%％]\s*$/,'')); const s=String(v??"").trim().replace(/[,，]/g,"").replace(/^[¥￥]/,"").replace(/[%％]$/,"").trim(); return s&&Number.isFinite(Number(s))?Number(s):NaN; }
function fmtMoney(v){ const n=toNum(v); if(isNaN(n)) return "—"; return "¥"+n.toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2}); }
function fmtPct(v){ const n=toNum(v); if(isNaN(n)) return "—"; return n.toFixed(2)+"%"; }
/* 小数形式的比率（如效果判据里的平均利润率 0.083）→ "8.3%" */
function fPr(v){ return (typeof v==="number"&&!isNaN(v))?(v*100).toFixed(1)+"%":"—"; }
function moneyCls(v){ const n=toNum(v); return isNaN(n)?"":n>0?"pos":n<0?"neg":""; }
let toastTimer=null;
function hideToast(){ const t=$("toast"); if(t) t.classList.remove("show"); clearTimeout(toastTimer); }
/* type: info(默认) / ok / warn / err；opt.action = {label, fn} 时右侧出现「撤销」，停留时间加长 */
function toast(msg,opt){
  const t=$("toast"); if(!t) return;
  opt = (typeof opt==="string") ? {kind:opt} : (opt||{});
  t.className = "toast show k-" + (opt.kind || "info");
  const m=$("toastMsg");
  if(m) m.textContent=msg; else t.textContent=msg;
  const a=$("toastAct");
  clearTimeout(toastTimer);
  if(a){
    if(opt.action){
      a.textContent=opt.action.label||"撤销";
      a.classList.remove("hidden");
      a.onclick=ev=>{ ev.preventDefault(); ev.stopPropagation(); hideToast(); try{ opt.action.fn(); }catch(err){ console.error(err); } };
    }else{
      a.classList.add("hidden"); a.onclick=null;
    }
  }
  toastTimer=setTimeout(hideToast, opt.ms || (opt.action?6500:2600));
}
/* 一键复制（捕获阶段拦截，避免触发抽屉钻取） */
function copyText(s){
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(s).then(()=>toast("已复制："+(s.length>30?s.slice(0,30)+"…":s),"ok")).catch(()=>fallbackCopy(s));
  } else fallbackCopy(s);
}
function fallbackCopy(s){
  const ta=document.createElement("textarea"); ta.value=s;
  ta.style.position="fixed"; ta.style.opacity="0"; document.body.appendChild(ta);
  ta.focus(); ta.select();
  try{ document.execCommand("copy"); toast("已复制："+(s.length>30?s.slice(0,30)+"…":s),"ok"); }
  catch(_){ toast("复制失败，请手动复制","err"); }
  ta.remove();
}
document.addEventListener("click",e=>{
  const c=e.target.closest(".cpy");
  if(!c) return;
  e.stopPropagation(); e.preventDefault();
  copyText(c.dataset.cpy||"");
},true);

/* ================= 筛选 / 搜索 / 排序 ================= */
function computeFiltered(){
  const kw = searchText.trim().toLowerCase();
  const searchCols = HEADERS.filter(h=>["店铺名称","日期","店铺款式编码","商品名称","款式编码(参考)","商品简称","颜色及规格","商品类目"].includes(h));
  const useSearchCols = searchCols.length?searchCols:["店铺名称","日期","店铺款式编码","商品名称"];
  filtered = ROWS.filter(r=>{
    if(kw){
      let hit=false;
      for(const c of useSearchCols){ if(String(r[c]||"").toLowerCase().includes(kw)){hit=true;break;} }
      if(!hit) return false;
    }
    for(const c in colFilters){
      const f=colFilters[c];
      if(f.type==="values"){ if(!f.vals.has(f.products?window.__ops.rowKey(r):r[c]||"")) return false; }
      else if(f.type==="text"){ if(String(r[c]||"").toLowerCase().indexOf(f.text)<0) return false; }
      else if(f.type==="num"){ const n=toNum(r[c]); if(isNaN(n)||!numMatch(f,n)) return false; }
      else if(f.type==="daterange"){ const v=String(r[c]||"").slice(0,10); if(!v||v<f.a||v>f.b) return false; }
    }
    return true;
  });
  const col=sort.col, dir=sort.dir;
  filtered.sort((a,b)=>cmpValues(col,a[col],b[col],dir,false));
}

/* ================= 渲染 ================= */
function render(){
  computeFiltered();
  updateSortInfo();
  renderStats(); renderFilterChips(); renderTable(); renderPager();
}

/* ===== 明细页统计条：较上期涨跌 =====
 * 周期口径：当前周期 = 明细页「日期」列的区间筛选；上一周期 = 紧挨着开始日之前、天数相同的一段。
 * 日期筛选不是区间（没选 / 全部）时整条不显示涨跌行。
 * 涨跌一律「先求和再相除」，不对每行的比率取平均。
 */
function statPeriod(){
  const f=colFilters["日期"];
  if(!f||f.type!=="daterange"||!f.a||!f.b) return null;
  const d0=Date.parse(f.a+"T00:00:00Z"), d1=Date.parse(f.b+"T00:00:00Z");
  if(isNaN(d0)||isNaN(d1)||d1<d0) return null;
  const days=Math.round((d1-d0)/864e5)+1;
  const fmt=dt=>dt.toISOString().slice(0,10);
  return {a:f.a, b:f.b, pa:fmt(new Date(d0-days*864e5)), pb:fmt(new Date(d0-864e5)), days:days};
}
/* 取某段日期内的行：搜索与「日期」以外的筛选条件照常生效 */
function rowsInPeriod(a,b){
  const kw=searchText.trim().toLowerCase();
  const cols=HEADERS.filter(h=>["店铺名称","日期","店铺款式编码","商品名称","款式编码(参考)","商品简称","颜色及规格","商品类目"].includes(h));
  const sc=cols.length?cols:["店铺名称","日期","店铺款式编码","商品名称"];
  const others={...colFilters}; delete others["日期"];
  return ROWS.filter(r=>{
    const dv=String(r["日期"]||"").slice(0,10);
    if(!dv||dv<a||dv>b) return false;
    if(kw){ let hit=false; for(const c of sc){ if(String(r[c]||"").toLowerCase().includes(kw)){hit=true;break;} } if(!hit) return false; }
    for(const c in others){
      const f=others[c];
      if(f.type==="values"){ if(!f.vals.has(f.products?window.__ops.rowKey(r):r[c]||"")) return false; }
      else if(f.type==="text"){ if(String(r[c]||"").toLowerCase().indexOf(f.text)<0) return false; }
      else if(f.type==="num"){ const n=toNum(r[c]); if(isNaN(n)||!numMatch(f,n)) return false; }
      else if(f.type==="daterange"){ const v=String(r[c]||"").slice(0,10); if(!v||v<f.a||v>f.b) return false; }
    }
    return true;
  });
}
const fmtRateVal=fmtPct;
/* 涨跌行：kind = money(百分比) / rate(pp)；neutral=true 时不分好坏，只留箭头 */
function statDelta(kind,cur,prev,per,neutral){
  if(!per) return null;
  const pv=kind==="rate"?fmtRateVal(prev):fmtMoney(prev);
  const tip=`上期 ${per.pa.slice(5)}~${per.pb.slice(5)}：${pv}`;
  const noPrev={txt:"—",cls:"flat",tip:"上一周期无数据"};
  let d;
  if(!Number.isFinite(cur)||!Number.isFinite(prev)) return {txt:"数据不足",cls:"flat",tip:"本期或上期缺少完整金额"};
  if(kind==="money"){
    if(!prev) return noPrev;                 /* 上期为 0 或没有数据：百分比算不出来 */
    d=(cur-prev)/Math.abs(prev)*100;
  }else{
    if(isNaN(cur)||isNaN(prev)) return noPrev;
    d=cur-prev;
  }
  if(Math.abs(d)<0.05) return {txt:"持平",cls:"flat",tip:tip};
  const up=d>0, arrow=up?"▲":"▼";
  const txt=kind==="rate"?`${arrow} ${Math.abs(d).toFixed(1)}pp`:`${arrow} ${Math.abs(d).toFixed(1)}%`;
  return {txt:txt, cls:neutral?"flat":(up?"up":"down"), tip:tip};
}

function renderStats(){
  const t=computeTotals(filtered);
  const per=statPeriod();
  const pt=per?computeTotals(rowsInPeriod(per.pa,per.pb)):null;
  const rate=t.sm?t.pf/t.sm*100:NaN, prate=(pt&&pt.sm)?pt.pf/pt.sm*100:NaN;
  /* d 为 null 时连 .stat-d 一起不输出，不留空行 */
  const f=(label,text,cls,d,main,key)=>{
    const dline=d?`<div class="stat-d ${d.cls}" title="${esc(d.tip)}">${d.txt}</div>`:"";
    const coverage=key&&t.valid[key]<t.count?`<div class="stat-d flat">已提供 ${t.valid[key]} / ${t.count} 行</div>`:"";
    return `<div class="stat${main?" stat-main":""}${main&&t.pf<0?" neg":""}"><div class="label">${label}</div><div class="val ${cls||""}">${text}</div>${coverage}${dline}</div>`;
  };
  $("statsBar").innerHTML =
    f("净利润合计",fmtMoney(t.pf),moneyCls(t.pf),statDelta("money",t.pf,pt?.pf,per),true,"pf")+
    f("成交金额合计",fmtMoney(t.sm),"",statDelta("money",t.sm,pt?.sm,per),false,"sm")+
    f("推广费用合计",fmtMoney(t.ad),"",statDelta("money",t.ad,pt?.ad,per,true),false,"ad")+
    f("利润率",fmtRateVal(rate),"",statDelta("rate",rate,prate,per))+
    f("数据行数",t.count.toLocaleString(),"",null)+
    f("商品成本合计",fmtMoney(t.sc),"",null,false,"sc")+
    f("毛利润合计",fmtMoney(t.gl),moneyCls(t.gl),null,false,"gl")+
    `<button type="button" class="btn mobile-only" id="moreStats" aria-expanded="${$("statsBar").classList.contains("expanded")}">${$("statsBar").classList.contains("expanded")?"收起指标":"更多指标"}</button>`;
}
$("statsBar").addEventListener("click",e=>{
  if(!e.target.closest("#moreStats")) return;
  const open=$("statsBar").classList.toggle("expanded");
  e.target.setAttribute("aria-expanded",String(open)); e.target.textContent=open?"收起指标":"更多指标";
});
$("mobileTools").onclick=e=>e.currentTarget.setAttribute("aria-expanded",String($("detailTools").classList.toggle("expanded")));

function renderFilterChips(){
  const box=$("filterChips"); box.innerHTML="";
  const entries=Object.entries(colFilters);
  if(!entries.length) return;
  const label = document.createElement("span"); label.style.cssText="font-size:12px;color:var(--text3);align-self:center"; label.textContent="筛选：";
  box.appendChild(label);
  for(const [c,f] of entries){
    const chip=document.createElement("span"); chip.className="filterchip";
    let txt;
    if(f.type==="values") txt = `${dispName(c)}: ${f.vals.size} 项`;
    else if(f.type==="num") txt = f.op==="between" ? `${dispName(c)}: ${f.a}~${f.b}` : `${dispName(c)} ${(NUM_OP_LABEL[f.op]||f.op)} ${f.a}`;
    else if(f.type==="daterange") txt = `${dispName(c)}: ${f.a} ~ ${f.b}`;
    else txt = `${dispName(c)} 含 "${f.text}"`;
    chip.innerHTML = esc(txt)+' <span class="x">✕</span>';
    chip.title = c;
    chip.onclick=()=>{ delete colFilters[c]; page=1; render(); };
    box.appendChild(chip);
  }
}

function sumColWidths(){ return visibleCols.reduce((a,c)=>a+(colWidths[c]||120),0); }
function applyTableLayout(){
  const table=$("mainTable");
  const old=document.getElementById("tcolgroup"); if(old) old.remove();
  if(fixedLayout){
    const cg=document.createElement("colgroup"); cg.id="tcolgroup";
    cg.innerHTML=visibleCols.map(c=>`<col style="width:${colWidths[c]||120}px">`).join("")+`<col style="width:${REC_COL_W}px">`;
    table.insertBefore(cg,table.firstChild);
    table.style.tableLayout="fixed";
    table.style.width=Math.max(sumColWidths()+REC_COL_W, $("tableWrap").clientWidth)+"px";
    table.classList.add("fixed");
  }else{
    table.style.tableLayout=""; table.style.width=""; table.classList.remove("fixed");
  }
}
function setColWidth(col,w){
  colWidths[col]=w;
  const idx=visibleCols.indexOf(col);
  const cg=document.getElementById("tcolgroup");
  if(cg&&idx>=0&&cg.children[idx]) cg.children[idx].style.width=w+"px";
  const table=$("mainTable");
  table.style.width=Math.max(sumColWidths()+REC_COL_W, $("tableWrap").clientWidth)+"px";
  const dg=document.querySelector("#dBody colgroup");
  if(dg&&idx>=0&&dg.children[idx]) dg.children[idx].style.width=w+"px";
  const dt=document.querySelector("#dBody table");
  if(dt&&dt.style.tableLayout==="fixed") dt.style.width=Math.max(sumColWidths(), dt.parentElement.clientWidth)+"px";
}
/* 固定在最左的列：图片 → 店铺款式编码 → 其余保持原顺序（v3.7.0） */
const PIN_COLS=["图片","店铺款式编码"];
/* 带数据条的列：成交金额 / 推广费用 / 净利润 / 利润率 */
const BAR_COLS=["商品销售数据-商品销售金额(扣退)","利润-其中：推广费","利润-经营利润","经营利润-占比"];
const BAR_PN=new Set(["利润-经营利润","经营利润-占比"]);
/* 视图偏好：真正的值在「偏好模块」里从 plb_prefs_v1 读出来赋给这两个变量；
 * 这里只做外层声明，因为 renderTable 在外层作用域，读不到那边的 prefs。 */
let dataBars=false, density="normal", lossTint=true;
function pinCols(){
  const head=PIN_COLS.filter(c=>visibleCols.includes(c));
  if(!head.length) return;
  const next=head.concat(visibleCols.filter(c=>!PIN_COLS.includes(c)));
  if(next.join("\u0001")!==visibleCols.join("\u0001")) visibleCols=next;
}
/* 固定列的 left 不写死：累加前一列的实际宽度，渲染 / 改列 / 改行高 / 改窗口后都要重算 */
function syncSticky(){
  const tbl=$("mainTable"); if(!tbl) return;
  const ths=[...tbl.querySelectorAll("thead th")];
  let x=0; const placed=[];
  ths.forEach((th,i)=>{
    if(!th.classList.contains("stk")) return;
    th.style.left=x+"px";
    placed.push([i,x]);
    x+=th.offsetWidth;
  });
  if(!placed.length) return;
  tbl.querySelectorAll("tbody tr, tfoot tr").forEach(tr=>{
    placed.forEach(([i,l])=>{ const td=tr.children[i]; if(td) td.style.left=l+"px"; });
  });
}

let drawVisibleRows=null, tableFrame=0;
function scheduleVisibleRows(){
  if(drawVisibleRows&&!tableFrame) tableFrame=requestAnimationFrame(()=>{ tableFrame=0; drawVisibleRows?.(); });
}
$("tableWrap").addEventListener("scroll",scheduleVisibleRows,{passive:true});
new ResizeObserver(scheduleVisibleRows).observe($("tableWrap"));
function renderTable(){
  const thead=$("thead"), tbody=$("tbody"), table=$("mainTable");
  drawVisibleRows=null;
  pinCols();
  applyTableLayout();
  if(!ROWS.length){ table.classList.add("hidden"); $("emptyState").classList.remove("hidden"); $("pager").style.display="none"; $("statsBar").style.display="none"; return; }
  table.classList.remove("hidden"); $("emptyState").classList.add("hidden"); $("pager").style.display="flex"; $("statsBar").style.display="flex";

  /* 数据条基准取当前筛选的全部行（不是当前页），翻页比例才不变 */
  const barMax={};
  if(dataBars){
    for(const c of BAR_COLS){
      let mx=0;
      for(const r of filtered){ const n=Math.abs(toNum(r[c])); if(!isNaN(n)&&n>mx) mx=n; }
      barMax[c]=mx;
    }
  }
  const stkCols=PIN_COLS.filter(c=>visibleCols.includes(c));
  const stkLast=stkCols[stkCols.length-1];
  const stkCls=c=>stkCols.includes(c)?(" stk"+(c===stkLast?" stk-last":"")):"";

  let h="<tr>";
  for(const c of visibleCols){
    const arrow = sort.col===c ? `<span class="arrow">${sort.dir>0?"▲":"▼"}</span>` : `<span class="arrow" style="opacity:.25">⇅</span>`;
    const fon = colFilters[c] ? " on" : "";
    const isNum = MONEY_COLS.has(c)||PCT_COLS.has(c);
    h+=`<th class="${((isNum?"num":"")+stkCls(c)).trim()}" data-col="${esc(c)}" draggable="true" title="拖动调整列顺序 / 点击排序"><span class="hwrap"><span class="ctitle" title="${esc(c)}">${esc(dispName(c))}</span>${arrow}<span class="ficon${fon}" data-f="${esc(c)}" title="筛选">▾</span></span><span class="rz" data-rz="${esc(c)}" title="拖动调整列宽"></span></th>`;
  }
  h+=`<th class="rec-th" title="该链接最近一次投放调整；点击查看时间线与效果对比"><span class="hwrap"><span>调整记录</span></span></th>`;
  h+="</tr>";
  thead.innerHTML=h;

  const total=filtered.length;
  const maxPage=(pageSize===999999?1:Math.max(1,Math.ceil(total/pageSize)));
  if(page>maxPage) page=maxPage;
  const start=pageSize===999999?0:(page-1)*pageSize;
  const virtual=pageSize===999999&&total>200, rowHeight=density==="compact"?44:60;
  table.classList.toggle("virtual",virtual);
  table.style.setProperty("--row-height",rowHeight+"px");
  let previousStart=-1,previousEnd=-1;
  function paintRows(){
    const wrap=$("tableWrap"), visibleStart=Math.max(0,Math.floor(wrap.scrollTop/rowHeight)-6);
    const from=virtual?Math.min(total-1,visibleStart):start;
    const to=Math.min(total,virtual?from+Math.ceil(wrap.clientHeight/rowHeight)+14:start+pageSize);
    if(from===previousStart&&to===previousEnd) return;
    previousStart=from; previousEnd=to;
    let b="";
    const spacer=n=>n>0?`<tr class="vspace" aria-hidden="true"><td colspan="${visibleCols.length+1}" style="height:${n*rowHeight}px"></td></tr>`:"";
    if(virtual) b+=spacer(from);
    for(let i=from;i<to;i++){
      const r=filtered[i];
      const dmk=(typeof adjDateMark==="function")?adjDateMark(r["店铺款式编码"],r["日期"],true,r):"";
      const pv=toNum(r["利润-经营利润"]);
      const loss=!isNaN(pv)&&pv<0;          /* 净利润为 0 或空不算亏损 */
      const trCls=[dmk?"has-adj":"",loss?"is-loss":""].filter(Boolean).join(" ");
      b+=trCls?`<tr class="${trCls}">`:"<tr>";
      for(const c of visibleCols){
        const v=r[c]??"";
        const cellStk=stkCls(c);          /* 带前导空格，和 numCls 拼接才不会黏成一个类 */
        if(c==="图片"){
          b+= v? `<td class="${cellStk}"><img class="thumb" src="${esc(v)}" loading="lazy" data-img="${esc(v)}" data-imgfail="thumb"></td>`
               : `<td class="${cellStk}"><div class="thumb-ph">无图</div></td>`;
          continue;
        }
        const numCls = MONEY_COLS.has(c)||PCT_COLS.has(c) ? " num":"";
        let barCls="", barAttr="";
        if(dataBars&&BAR_COLS.includes(c)){
          barCls=" bar";
          const n=toNum(v);
          if(BAR_PN.has(c)) barCls+= (n>=0?" b-pos":" b-neg");
          const mx=barMax[c]||0, abs=Math.abs(n);
          if(mx>0&&!isNaN(n)&&abs>0) barAttr=` style="--w:${(abs/mx*100).toFixed(1)}%"`;
        }
        let inner;
        if(MONEY_COLS.has(c)) inner=`<span class="${moneyCls(v)}">${fmtMoney(v)}</span>`;
        else if(PCT_COLS.has(c)) inner=`<span class="pct">${fmtPct(v)}</span>`;
        else inner=esc(v)+(COPY_COLS.has(c)&&v?`<span class="cpy" data-cpy="${esc(v)}" title="点击复制">⧉</span>`:"");
        if(dmk&&c==="日期") inner+=dmk;
        const click = CLICK_COLS.has(c)&&v ? " clickable" : "";
        b+=`<td class="${(numCls+click+cellStk+barCls).trim()}"${barAttr}${CLICK_COLS.has(c)?` data-store="${esc(r.店铺名称||'')}" data-clickcol="${esc(c)}" data-clickval="${esc(v)}"`:""}>${inner}</td>`;
      }
      b+=(typeof recCellHtml==="function"?recCellHtml(r):"<td></td>");
      b+="</tr>";
    }
    if(virtual) b+=spacer(total-to);
    if(!total) b=`<tr><td colspan="${visibleCols.length+1}">没有匹配的商品 <button type="button" class="btn" data-clear-detail>清空筛选</button></td></tr>`;
    tbody.innerHTML=b;
    requestAnimationFrame(syncSticky);
  }
  if(virtual) drawVisibleRows=paintRows;
  paintRows();
  // 汇总行（基于当前筛选的全部行，吸底常显）
  const t=computeTotals(filtered);
  let f=`<tr>`;
  visibleCols.forEach((c,idx)=>{
    const numCls = MONEY_COLS.has(c)||PCT_COLS.has(c) ? " num":"";
    const label = idx===0 ? `<span class="sumlabel">汇总（${t.count.toLocaleString()} 行）</span>` : totalCell(c,t);
    f+=`<td class="${(numCls+stkCls(c)).trim()}">${label}</td>`;
  });
  f+=`<td class="rec-foot"></td>`;
  f+=`</tr>`;
  $("tfoot").innerHTML=f;
  /* 列宽要等布局稳定才量得准 */
  requestAnimationFrame(syncSticky);
}

function renderPager(){
  const total=filtered.length, maxPage=(pageSize===999999?1:Math.max(1,Math.ceil(total/pageSize)));
  $("rowCount").textContent=`共 ${total.toLocaleString()} 行（全部数据 ${ROWS.length.toLocaleString()} 行）`;
  $("pageInfo").textContent=`${page} / ${maxPage}`;
  $("pgFirst").disabled=$("pgPrev").disabled=page<=1;
  $("pgNext").disabled=$("pgLast").disabled=page>=maxPage;
}

/* ================= 列选择器 ================= */
function buildColPop(){
  const list=$("colPopList"); let h="";
  HEADERS.forEach((hd,i)=>{
    h+=`<label class="pitem"><input type="checkbox" data-hcol="${esc(hd)}" ${visibleCols.includes(hd)?"checked":""}><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(hd)}">${esc(dispName(hd))}</span><span class="grp">#${i+1}</span></label>`;
  });
  list.innerHTML=h;
  list.onchange=e=>{
    const cb=e.target; if(!cb.dataset.hcol) return;
    const c=cb.dataset.hcol;
    if(cb.checked){ if(!visibleCols.includes(c)) visibleCols.push(c); }
    else visibleCols=visibleCols.filter(x=>x!==c);
    // 保持 CSV 原顺序
    visibleCols.sort((a,b)=>HEADERS.indexOf(a)-HEADERS.indexOf(b));
    colWidths={}; fixedLayout=false;
    renderTable();
  };
}
function setCols(mode){
  visibleCols = mode==="all" ? [...HEADERS] : DEFAULT_COLS.filter(c=>HEADERS.includes(c));
  colWidths={}; fixedLayout=false;
  buildColPop(); renderTable();
}
function showColPop(anchor){
  const pop=$("colPop"); pop.style.display="flex";
  const r=anchor.getBoundingClientRect();
  let left=r.left-240; if(left<8) left=8;
  pop.style.left=left+"px"; pop.style.top=Math.min(r.bottom+6, innerHeight-480)+"px";
}
function hideColPop(){ $("colPop").style.display="none"; }

/* ================= 筛选弹层 ================= */
let filterPopCol=null;
/* 求除 excludeCol 外、满足搜索+其他筛选的基础行 */
function filterBaseRows(excludeCol){
  const others = {...colFilters}; delete others[excludeCol];
  const kw=searchText.trim().toLowerCase();
  return ROWS.filter(r=>{
    if(kw){ let hit=false; for(const c of ["店铺名称","日期","店铺款式编码","商品名称","款式编码(参考)","商品简称","颜色及规格","商品类目"]){ if(String(r[c]||"").toLowerCase().includes(kw)){hit=true;break;} } if(!hit) return false; }
    for(const c in others){
      const f=others[c];
      if(f.type==="values"){ if(!f.vals.has(f.products?window.__ops.rowKey(r):r[c]||"")) return false; }
      else if(f.type==="text"){ if(String(r[c]||"").toLowerCase().indexOf(f.text)<0) return false; }
      else if(f.type==="num"){ const n=toNum(r[c]); if(isNaN(n)||!numMatch(f,n)) return false; }
      else if(f.type==="daterange"){ const v=String(r[c]||"").slice(0,10); if(!v||v<f.a||v>f.b) return false; }
    }
    return true;
  });
}
function numMatch(f,n){
  switch(f.op){
    case "gt": return n>f.a;
    case "gte": return n>=f.a;
    case "lt": return n<f.a;
    case "lte": return n<=f.a;
    case "eq": return n===f.a;
    case "ne": return n!==f.a;
    case "between": return n>=f.a&&n<=f.b;
    default: return true;
  }
}
const NUM_OPS=[["gte","≥ 大于等于"],["gt","＞ 大于"],["lte","≤ 小于等于"],["lt","＜ 小于"],["eq","= 等于"],["ne","≠ 不等于"],["between","介于（含边界）"]];

function showFilterPop(anchor, col){
  filterPopCol=col;
  const oldPop=document.querySelector("#fpop"); if(oldPop) oldPop.remove();
  const pop=document.createElement("div"); pop.className="popover"; pop.id="fpop";
  document.body.appendChild(pop);
  const base=filterBaseRows(col);
  const cur=colFilters[col];
  const isNumericCol=MONEY_COLS.has(col)||PCT_COLS.has(col);

  if(col==="日期"){
    /* ---------- 日期列：日历区间选择 + 快捷筛选 ---------- */
    const fmtD=d=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
    const today=new Date();
    const todayStr=fmtD(today), yestStr=fmtD(new Date(today.getFullYear(),today.getMonth(),today.getDate()-1));
    const isDisabled=d=>fmtD(d)>=todayStr;   // 今天及以后不可选
    let selA=null, selB=null;
    if(cur&&cur.type==="daterange"){ selA=cur.a; selB=cur.b; }
    let view=new Date(today.getFullYear(), today.getMonth(), 1);
    if(selA){ const pp=selA.split("-"); view=new Date(+pp[0], +pp[1]-1, 1); }
    pop.style.minWidth="330px";
    pop.innerHTML=`<div class="phead"><span class="title">日期筛选</span></div>
      <div class="ptext">
        <div class="quick">
          <button class="btn" data-q="y">昨天</button><button class="btn" data-q="3">近3天</button><button class="btn" data-q="7">近7天</button>
          <button class="btn" data-q="14">近14天</button><button class="btn" data-q="30">近30天</button>
          <button class="btn" data-q="cm">本月</button><button class="btn" data-q="lm">上月</button>
        </div>
        <div id="calBox"></div>
        <div class="hint" id="calHint" style="margin-top:8px"></div>
      </div>
      <div class="pfoot"><button class="btn" id="fpClear">清除</button><button class="btn primary" id="fpApply">应用</button></div>`;
    const calBox=pop.querySelector("#calBox"), calHint=pop.querySelector("#calHint");
    const inRange=d=>{ const s2=fmtD(d); return selA&&selB&&s2>=selA&&s2<=selB; };
    const isEdge=d=>{ const s2=fmtD(d); return s2===selA||s2===selB; };
    function renderCal(){
      const y=view.getFullYear(), m=view.getMonth();
      let h2=`<div class="calhead"><button class="btn" id="calPrev">‹</button><span class="caltitle">${y} 年 ${m+1} 月</span><button class="btn" id="calNext">›</button></div><div class="grid">`;
      ["一","二","三","四","五","六","日"].forEach(w=>h2+=`<span class="dow">${w}</span>`);
      const firstDow=(new Date(y,m,1).getDay()+6)%7;
      const days=new Date(y,m+1,0).getDate();
      for(let i2=0;i2<firstDow;i2++) h2+=`<span></span>`;
      for(let d=1;d<=days;d++){
        const dt=new Date(y,m,d), s2=fmtD(dt);
        if(isDisabled(dt)){ h2+=`<span class="day off" title="仅可选择昨天及之前的日期">${d}</span>`; continue; }
        const cls="day"+(isEdge(dt)?" sel":inRange(dt)?" inrange":"");
        h2+=`<span class="${cls}" data-d="${s2}">${d}</span>`;
      }
      h2+=`</div>`;
      calBox.innerHTML=h2;
      pop.querySelector("#calPrev").onclick=()=>{ view=new Date(y,m-1,1); renderCal(); };
      pop.querySelector("#calNext").onclick=()=>{ view=new Date(y,m+1,1); renderCal(); };
      calBox.querySelectorAll(".day").forEach(el=>el.onclick=()=>{
        const d=el.dataset.d;
        if(!d||d>=todayStr) return;   // 今天及以后不可选
        if(!selA||(selA&&selB)){ selA=d; selB=null; }
        else if(d<selA){ selA=d; }
        else { selB=d; }
        renderCal(); updateHint();
      });
    }
    function updateHint(){
      calHint.textContent = selA ? (selB?`已选：${selA} ~ ${selB}`:`已选：${selA}（再点一个日期作为结束）`) : "点击日历选择开始与结束日期";
    }
    pop.querySelectorAll("[data-q]").forEach(b=>b.onclick=()=>{
      const q2=b.dataset.q;
      if(q2==="y"){ selA=selB=yestStr; }
      else if(q2==="cm"){ selA=fmtD(new Date(today.getFullYear(),today.getMonth(),1)); selB=yestStr<selA?selA:yestStr; }
      else if(q2==="lm"){ selA=fmtD(new Date(today.getFullYear(),today.getMonth()-1,1)); selB=fmtD(new Date(today.getFullYear(),today.getMonth(),0)); }
      else { const n=+q2; selA=fmtD(new Date(today.getFullYear(),today.getMonth(),today.getDate()-n)); selB=yestStr; }
      const pp=selA.split("-"); view=new Date(+pp[0],+pp[1]-1,1);
      renderCal(); updateHint();
    });
    pop.querySelector("#fpApply").onclick=()=>{
      if(!selA){ toast("请先选择日期"); return; }
      colFilters[col]={type:"daterange",a:selA,b:selB||selA};
      page=1; render(); pop.remove();
    };
    pop.querySelector("#fpClear").onclick=()=>{ delete colFilters[col]; page=1; render(); pop.remove(); };
    renderCal(); updateHint();
  }else if(isNumericCol){
    /* ---------- 数值列：条件筛选 / 选项勾选 双模式 ---------- */
    const nums=base.map(r=>toNum(r[col])).filter(n=>!isNaN(n));
    const mn=nums.length?Math.min(...nums):0, mx=nums.length?Math.max(...nums):0;
    const f=cur&&cur.type==="num"?cur:null;
    const fmtV=PCT_COLS.has(col)?fmtPct:fmtMoney;
    const counts=new Map();
    for(const r of base){ const v=r[col]||""; counts.set(v,(counts.get(v)||0)+1); }
    const entries=[...counts.entries()].sort((x,y)=>toNum(x[0])-toNum(y[0]));
    pop.style.minWidth="380px";
    pop.innerHTML=`<div class="phead"><span class="title">筛选：${esc(dispName(col))}</span></div>
      <div class="ptext">
        <div class="tabs"><button class="btn fptab on" id="tabCond">条件筛选</button><button class="btn fptab" id="tabVals">选项勾选（${entries.length}）</button></div>
        <div id="fpCond">
          <div class="hint" style="margin:0 0 8px">当前范围：${fmtV(mn)} ~ ${fmtV(mx)}（共 ${base.length.toLocaleString()} 行）</div>
          <select id="fpOp">${NUM_OPS.map(([k,l])=>`<option value="${k}" ${f&&f.op===k?"selected":""}>${l}</option>`).join("")}</select>
          <div class="row" style="margin-top:8px">
            <input type="text" id="fpA" placeholder="数值" value="${f?f.a:""}">
            <span id="fpAnd" style="color:var(--text3)" ${f&&f.op==="between"?"":"hidden"}>~</span>
            <input type="text" id="fpB" placeholder="数值" value="${f&&f.op==="between"?f.b:""}" ${f&&f.op==="between"?"":"hidden"}>
          </div>
          <div class="hint">如：净利润 ＞ 1000；成交金额 介于 500 ~ 2000。可对不同列叠加多个条件。</div>
        </div>
        <div id="fpVals" hidden>
          <input type="text" placeholder="搜索选项…" id="fpSearch">
          <div class="valsbox" id="fpList">
          ${entries.map(([v,cnt])=>{const ck=cur&&cur.type==="values"&&cur.vals.has(v)?"checked":"";return `<label class="pitem" data-v="${esc(v)}"><input type="checkbox" ${ck}><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(v)}">${esc(v)}</span><span class="cnt">${cnt}</span></label>`;}).join("")}
          </div>
        </div>
      </div>
      <div class="pfoot" id="fpFoot"></div>`;
    let tab="cond";
    const foot=pop.querySelector("#fpFoot");
    const applyNum=()=>{
      const op=pop.querySelector("#fpOp"), a=pop.querySelector("#fpA"), b=pop.querySelector("#fpB");
      const v=toNum(a.value);
      if(isNaN(v)){ toast("请输入有效数值"); a.focus(); return; }
      if(op.value==="between"){
        const w=toNum(b.value);
        if(isNaN(w)){ toast("请输入有效的第二个数值"); b.focus(); return; }
        colFilters[col]={type:"num",op:"between",a:Math.min(v,w),b:Math.max(v,w)};
      }else colFilters[col]={type:"num",op:op.value,a:v,b:0};
      page=1; render(); pop.remove();
    };
    const applyVals=()=>{
      const list=pop.querySelector("#fpList"); const sel=new Set();
      list.querySelectorAll(".pitem").forEach(it=>{ if(it.querySelector("input").checked) sel.add(it.dataset.v); });
      if(sel.size===0||sel.size===entries.length) delete colFilters[col];
      else colFilters[col]={type:"values",vals:sel};
      page=1; render(); pop.remove();
    };
    const renderFoot=()=>{
      if(tab==="cond"){
        foot.innerHTML=`<button class="btn" id="fpClear">清除</button><button class="btn primary" id="fpApply">应用</button>`;
        pop.querySelector("#fpApply").onclick=applyNum;
        pop.querySelector("#fpClear").onclick=()=>{ delete colFilters[col]; page=1; render(); pop.remove(); };
        const op=pop.querySelector("#fpOp"), a=pop.querySelector("#fpA"), b=pop.querySelector("#fpB"), and=pop.querySelector("#fpAnd");
        op.onchange=()=>{ const isB=op.value==="between"; b.hidden=!isB; and.hidden=!isB; };
        a.onkeydown=b.onkeydown=e=>{ if(e.key==="Enter") applyNum(); };
        a.focus();
      }else{
        foot.innerHTML=`<button class="btn" id="fpAll">全选</button><button class="btn" id="fpInv">反选</button><button class="btn primary" id="fpApply">应用</button>`;
        const list=pop.querySelector("#fpList");
        pop.querySelector("#fpAll").onclick=()=>{ const boxes=[...list.querySelectorAll("input")]; const all=boxes.every(x=>x.checked); boxes.forEach(x=>x.checked=!all); };
        pop.querySelector("#fpInv").onclick=()=>{ list.querySelectorAll("input").forEach(x=>x.checked=!x.checked); };
        pop.querySelector("#fpApply").onclick=applyVals;
        pop.querySelector("#fpSearch").oninput=e=>{ const kw=e.target.value.toLowerCase(); list.querySelectorAll(".pitem").forEach(it=>it.style.display=it.dataset.v.toLowerCase().includes(kw)?"":"none"); };
      }
    };
    const setTab=t=>{
      tab=t;
      pop.querySelector("#tabCond").classList.toggle("on",t==="cond");
      pop.querySelector("#tabVals").classList.toggle("on",t==="vals");
      pop.querySelector("#fpCond").hidden=t!=="cond";
      pop.querySelector("#fpVals").hidden=t!=="vals";
      renderFoot();
    };
    pop.querySelector("#tabCond").onclick=()=>setTab("cond");
    pop.querySelector("#tabVals").onclick=()=>setTab("vals");
    if(cur&&cur.type==="values") setTab("vals"); else setTab("cond");
    }else{
    /* ---------- 文本/日期列：多选勾选（不限选项数量） ---------- */
    const counts=new Map();
    for(const r of base){ const v=r[col]||""; counts.set(v,(counts.get(v)||0)+1); }
    const entries=[...counts.entries()];
    const dateLike=entries.length&&entries.every(([v])=>isDateStr(v));
    if(dateLike) entries.sort((x,y)=>String(x[0]).localeCompare(String(y[0])));
    else entries.sort((x,y)=>y[1]-x[1]||String(x[0]).localeCompare(String(y[0]),"zh"));
    let h=`<div class="phead"><span class="title">筛选：${esc(dispName(col))}（${entries.length} 项）</span></div>`;
    h+=`<div class="psearch"><input type="text" placeholder="搜索选项…" id="fpSearch"></div>`;
    h+=`<div class="plist" id="fpList">`;
    for(const [v,cnt] of entries){
      const checked = cur&&cur.type==="values"&&cur.vals.has(v) ? "checked":"";
      h+=`<label class="pitem" data-v="${esc(v)}"><input type="checkbox" ${checked}><span title="${esc(v)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(v)||"<i style='color:var(--text3)'>(空)</i>"}</span><span class="cnt">${cnt}</span></label>`;
    }
    h+=`</div>`;
    h+=`<div class="pfoot"><button class="btn" id="fpAll">全选</button><button class="btn" id="fpInv">反选</button><button class="btn primary" id="fpApply">应用</button></div>`;
    pop.innerHTML=h;
    const list=pop.querySelector("#fpList");
    pop.querySelector("#fpSearch").oninput=e=>{
      const kw=e.target.value.toLowerCase();
      list.querySelectorAll(".pitem").forEach(it=>it.style.display=it.dataset.v.toLowerCase().includes(kw)?"":"none");
    };
    pop.querySelector("#fpAll").onclick=()=>{ const boxes=[...list.querySelectorAll("input")]; const all=boxes.every(x=>x.checked); boxes.forEach(x=>x.checked=!all); };
    pop.querySelector("#fpInv").onclick=()=>{ list.querySelectorAll("input").forEach(x=>x.checked=!x.checked); };
    pop.querySelector("#fpApply").onclick=()=>{
      const sel=new Set();
      list.querySelectorAll(".pitem").forEach(it=>{ if(it.querySelector("input").checked) sel.add(it.dataset.v); });
      if(sel.size===0||sel.size===entries.length) delete colFilters[col];
      else colFilters[col]={type:"values",vals:sel};
      page=1; render(); pop.remove();
    };
  }
  pop.style.display="flex";
  const r=anchor.getBoundingClientRect();
  let left=r.left-100; if(left<8) left=8; if(left+300>innerWidth) left=innerWidth-308;
  pop.style.left=left+"px"; pop.style.top="0px";
  setTimeout(()=>{ pop.style.top=Math.min(r.bottom+4, Math.max(8,innerHeight-pop.offsetHeight-10))+"px"; },0);
}

/* ================= 汇总视图 ================= */
let viewMode="detail";
let dateShops=new Set();      // 空 = 全部店铺
let dateLinks=new Set();      // 空 = 所有链接
let dateGroup="date";         // date=按天 | shop=按店铺 | link=按链接
let dateRange={a:"",b:""};    // 汇总页时间范围
let dateSort={key:"date",dir:-1};

const SHOP_SUM_COLS=[
  {key:"shop",label:"店铺"},
  {key:"count",label:"行数",num:true},
  {key:"amount",label:"成交金额",num:true,money:true},
  {key:"cost",label:"商品成本",num:true,money:true},
  {key:"profit",label:"净利润",num:true,money:true},
  {key:"profitRate",label:"净利润率",num:true,rate:true},
  {key:"gm",label:"毛利润",num:true,money:true},
  {key:"gmRate",label:"毛利率",num:true,rate:true},
  {key:"ad",label:"推广费用",num:true,money:true},
  {key:"adRate",label:"推广费占比",num:true,rate:true},
  {key:"roi",label:"平衡投产",num:true,roi:true},
];

/* 平衡投产：扣推广利润率=(推广费+净利润)/成交额（5位小数），平衡投产=1/率（2位小数）；利润率≤0 时无意义 */
function calcRoi(amount,ad,profit){
  const rate=amount>0?Math.round((ad+profit)/amount*1e5)/1e5:NaN;
  return (isNaN(rate)||rate<=0)?NaN:Math.round(1/rate*100)/100;
}

/* 顶栏控件按页显隐：document 级搜索/排序/显示列/清空筛选 仅在明细页有意义 */
function paintTopbarMode(v){
  const tb=$("topbar"); if(tb) tb.classList.toggle("donly-hide", v!=="detail");
  const db=$("detailTools"); if(db) db.classList.toggle("hidden", v!=="detail");
  if(v!=="detail"){ hideColPop(); const cp=document.getElementById("colPop"); if(cp) cp.style.display="none"; }
}

/* 视图页签：class 与 aria-selected 一起改，键盘切换读屏也能读到当前页 */
function paintViewTabs(v){
  document.querySelectorAll("#viewTabs .vtab").forEach(t=>{
    const on=t.dataset.view===v;
    t.classList.toggle("on",on);
    t.setAttribute("aria-selected",on?"true":"false");
  });
}
function switchView(v){
  viewMode=v;
  paintTopbarMode(v);
  paintViewTabs(v);
  const detail=v==="detail";
  $("statsBar").classList.toggle("hidden",!detail);
  $("tableWrap").classList.toggle("hidden",!detail);
  $("pager").classList.toggle("hidden",!detail);
  $("sumWrap").classList.toggle("hidden",detail);
  $("dateCtrl").classList.toggle("hidden",detail);
  $("dateSumTableWrap").classList.toggle("hidden",detail);
  if(!detail) renderDateSummary();
  if(typeof paintLgFilters==="function") paintLgFilters();
}

function aggregateBy(rows,keyCol){
  const map=new Map();
  for(const r of rows){
    const k=r[keyCol]||"(空)";
    const groupKey=keyCol==='店铺款式编码'?JSON.stringify([r.店铺名称,k]):k;
    let o=map.get(groupKey);
    if(!o){ o={key:k,label:k,count:0,amount:0,cost:0,profit:0,gm:0,ad:0,shopsArr:new Set(),namesArr:new Set()}; map.set(groupKey,o); }
    o.count++;
    o.shopsArr.add(r["店铺名称"]||"(空)");
    o.namesArr.add(r["商品名称"]||"(无名称)");
    o.amount+=toNum(r[SALES_COL]); o.cost+=toNum(r["商品销售数据-商品销售成本(扣退)"]);
    o.profit+=toNum(r["利润-经营利润"]); o.gm+=toNum(r["利润-毛利额"]); o.ad+=toNum(r["利润-其中：推广费"]);
  }
  const arr=[...map.values()];
  for(const o of arr){
    o.shop=o.key; o.date=o.key; o.link=o.key; o.code=o.key;
    o.name=[...o.namesArr].sort((a,b)=>a.localeCompare(b,"zh")).join("、");
    o.shopsList=[...o.shopsArr].sort((a,b)=>a.localeCompare(b,"zh"));
    o.shops=o.shopsList.length===1?o.shopsList[0]:`${o.shopsList.length} 家店铺`;
    o.profitRate=o.amount?o.profit/o.amount*100:NaN;
    o.gmRate=o.amount?o.gm/o.amount*100:NaN;
    o.adRate=o.amount?o.ad/o.amount*100:NaN;
    o.roi=calcRoi(o.amount,o.ad,o.profit);
  }
  return arr;
}

function sumCell(c,v){
  if(c.key==="count") return v.toLocaleString();
  if(c.money) return `<span class="${v>0?"pos":v<0?"neg":""}">${fmtMoney(v)}</span>`;
  if(c.rate) return isNaN(v)?"—":`<span class="pct">${v.toFixed(2)}%</span>`;
  if(c.roi) return isNaN(v)?"—":`<span style="color:var(--accent);font-weight:600">${v.toFixed(2)}</span>`;
  return esc(v);
}

function renderSumTable(tableId,cols,rows,sort,totLabel,markFn){
  const sorted=[...rows].sort((x,y)=>{
    if(["shop","date","shops","code","name","link"].includes(sort.key)) return String(x[sort.key]).localeCompare(String(y[sort.key]),"zh")*sort.dir;
    const vx=toNum(x[sort.key]), vy=toNum(y[sort.key]);
    if(isNaN(vx)) return 1; if(isNaN(vy)) return -1;
    return (vx-vy)*sort.dir;
  });
  let h="<thead><tr>";
  for(const c of cols){
    const arrow=sort.key===c.key?`<span class="sarrow">${sort.dir>0?"▲":"▼"}</span>`:"";
    const tip=c.roi
      ?' title="平衡投产=1/扣推广利润率；扣推广利润率=(推广费用+净利润)/成交额。点击数值查看计算过程"'
      :' title="点击排序"';
    h+=`<th class="${c.num?"num":""}" data-sk="${c.key}"${tip}>${c.label}${arrow}</th>`;
  }
  h+="</tr></thead><tbody>";
  for(const r of sorted){
    h+="<tr>";
    const mk=(typeof markFn==="function")?(markFn(r)||""):"";
    cols.forEach((c,ci)=>{
      let inner;
      if(c.key==="name"){
        inner=esc(r.name||"—");
      }else if(c.shops){
        inner=r.shopsList.map(s=>`<span class="linkcell" data-drill="shopLinks" data-val="${esc(s==="(空)"?"":s)}" title="点击查看该店铺各链接的汇总">${esc(s)}</span>`).join("、");
      }else if(c.drill){
        inner=`<span class="linkcell" data-drill="${c.drill}" data-store="${esc(r.shopsList[0])}" data-val="${esc(r.key==="(空)"?"":r.key)}" title="点击钻取下一层">${sumCell(c,r[c.key])}</span>`;
      }else inner=sumCell(c,r[c.key]);
      /* 链接ID / 链接标题：加一键复制 */
      if((c.key==="code"||c.key==="name"||c.key==="link")&&r[c.key]&&r[c.key]!=="—"){
        inner+=`<span class="cpy" data-cpy="${esc(r[c.key])}" title="点击复制${c.key==="name"?"链接标题":"链接ID"}">⧉</span>`;
      }
      if(ci===0&&mk) inner+=mk;
      const txtCls=(c.key==="shop"||c.key==="link"||c.key==="code")?" shopname":"";
      h+=`<td class="${c.num?"num":""}${txtCls}${c.roi?" roicell":""}"${txtCls?` title="${esc(c.shops?r.shopsList.join("、"):r[c.key])}"`:""}${c.roi?' title="点击查看计算过程"':""}>${inner}</td>`;
    });
    h+="</tr>";
  }
  h+="</tbody>";
  // 汇总行
  const t={count:0,amount:0,cost:0,profit:0,gm:0,ad:0};
  rows.forEach(r=>{t.count+=r.count;t.amount+=r.amount;t.cost+=r.cost;t.profit+=r.profit;t.gm+=r.gm;t.ad+=r.ad;});
  t.profitRate=t.amount?t.profit/t.amount*100:NaN;
  t.gmRate=t.amount?t.gm/t.amount*100:NaN;
  t.adRate=t.amount?t.ad/t.amount*100:NaN;
  t.roi=calcRoi(t.amount,t.ad,t.profit);
  h+="<tfoot><tr>"+cols.map(c=>{
    const inner=c.key==="shop"||c.key==="date"
      ?`<span class="sumlabel">${totLabel}</span>`
      :sumCell(c,t[c.key]);
    return `<td class="${c.num?"num":""}${c.roi?" roicell":""}"${c.roi?' title="点击查看计算过程"':""}>${inner}</td>`;
  }).join("")+"</tr></tfoot>";
  $(tableId).innerHTML=h;
  $(tableId)._sumRows=sorted; $(tableId)._sumTot=t;
}

function tsum(arr){ let n=0; arr.forEach(r=>n+=r.count); return n.toLocaleString(); }

function renderDateSummary(){
  if(!ROWS.length){ $("dateSumTable").innerHTML='<tbody><tr><td>导入利润表后，可按日期、店铺或链接汇总。 <button type="button" class="btn" data-import-summary>导入利润表</button></td></tr></tbody>'; $("dateSumHint").textContent=""; paintSumChart(null,null); return; }
  let rows=ROWS;
  if(dateShops.size) rows=rows.filter(r=>dateShops.has(r["店铺名称"]||""));
  if(dateLinks.size) rows=rows.filter(r=>dateLinks.has(r["店铺款式编码"]||""));
  if(dateRange.a) rows=rows.filter(r=>(r["日期"]||"")>=dateRange.a);
  if(dateRange.b) rows=rows.filter(r=>(r["日期"]||"")<=dateRange.b);
  if(!rows.length){ $("dateSumTable").innerHTML='<tbody><tr><td>当前范围没有匹配的商品 <button type="button" class="btn" data-clear-summary>清空筛选</button></td></tr></tbody>'; $("dateSumHint").textContent="0 行"; paintSumChart(null,null); return; }
  const keyCol=dateGroup==="shop"?"店铺名称":dateGroup==="link"?"店铺款式编码":"日期";
  const arr=aggregateBy(rows,keyCol);
  if(dateGroup==="date") arr.sort((x,y)=>x.key<y.key?-1:x.key>y.key?1:0);
  const firstCol=dateGroup==="shop"
    ?{key:"shop",label:"店铺",drill:"shopLinks"}
    :dateGroup==="link"
      ?{key:"link",label:"链接ID",drill:"linkDays"}
      :{key:"date",label:"日期",drill:"dayShops"};
  const extra=dateGroup==="link"?[{key:"name",label:"链接标题"}]:[];
  const shopCol={key:"shops",label:"店铺",shops:true};
  const cols=[firstCol,...extra,...(dateGroup!=="shop"?[shopCol]:[]),...SHOP_SUM_COLS.slice(1)];
  const unit=dateGroup==="shop"?"家店铺":dateGroup==="link"?"个链接":"天";
  const scopeTxt=[
    dateGroup==="shop"?"按店铺":dateGroup==="link"?"按链接":"按天",
    dateShops.size?[...dateShops].join("、"):"全部店铺",
    dateLinks.size?(dateLinks.size>3?`${dateLinks.size} 个链接`:[...dateLinks].join("、")):"所有链接",
    dateRange.a||dateRange.b?`日期 ${dateRange.a||"…"} ~ ${dateRange.b||"…"}`:"全部时间",
  ].join(" · ");
  $("dateSumHint").textContent=`${scopeTxt} · ${arr.length} ${unit} · ${rows.length.toLocaleString()} 行`;
  renderSumTable("dateSumTable",cols,arr,dateSort,`汇总（${arr.length} ${unit} · ${tsum(arr)} 行）`);
  paintSumChart(rows,arr);
}

/* --- 汇总页图表：按天画趋势、按店铺画占比条；数据不足时连容器一起不渲染 ---
 * dailySeries / chartSvg 定义在「调整记录模块」的闭包里，页面侧只通过 window.__chart 拿到它们
 */
function paintSumChart(rows,arr){
  const box=$("sumChart"); if(!box) return;
  const CH=window.__chart;
  /* 量一下自身内容宽度（先摘掉 hidden，否则 clientWidth 是 0），图按这个宽度出，高度才真是 180 */
  box.classList.remove("hidden");
  const innerW=Math.max(320,Math.round((box.clientWidth||936)-28));
  let html="";
  if(rows&&dateGroup==="date"&&CH){
    const series=CH.series(rows);            /* 已按日期升序 */
    if(series.length>=2){
      const w=innerW;
      html=`<div class="sum-chart-title">每日净利润与推广花费</div>`
        +`<div class="sum-chart-svg">${CH.svg(series,{metrics:["prof","ad"],h:180,w:w,colors:{prof:"var(--accent)",ad:"var(--text3)"}})}</div>`
        +`<div class="sum-chart-legend"><span><i style="background:var(--accent)"></i>净利润</span><span><i style="background:var(--text3)"></i>推广花费</span></div>`;
    }
  }else if(arr&&dateGroup==="shop"&&arr.length>=2){
    const list=[...arr].sort((x,y)=>y.amount-x.amount);
    const total=list.reduce((a,o)=>a+o.amount,0);
    const max=list[0]&&list[0].amount>0?list[0].amount:1;
    const row=(name,amount,profit)=>{
      const pct=total?(amount/total*100).toFixed(1):"0.0";
      const w=Math.max(0,Math.min(100,amount/max*100));
      return `<div class="shop-bar">`
        +`<div class="shop-bar-name" title="${esc(name)}">${esc(name)}</div>`
        +`<div class="shop-bar-track"><div class="shop-bar-fill" style="width:${w.toFixed(1)}%"></div></div>`
        +`<div class="shop-bar-val">${fmtMoney(amount)} · ${pct}% <span class="${profit>=0?"pos":"neg"}">${fmtMoney(profit)}</span></div>`
        +`</div>`;
    };
    let bars=list.slice(0,10).map(o=>row(o.key==="(空)"?"(空)":o.key,o.amount,o.profit)).join("");
    if(list.length>10){
      const rest=list.slice(10);
      bars+=row(`其他（${rest.length} 家）`,rest.reduce((a,o)=>a+o.amount,0),rest.reduce((a,o)=>a+o.profit,0));
    }
    html=`<div class="sum-chart-title">各店铺销售额占比</div>${bars}`;
  }
  box.innerHTML=html;
  box.classList.toggle("hidden",!html);
  /* 汇总页没有调整标记，只挂悬停 */
  if(html&&dateGroup==="date"&&CH&&CH.hover){
    const host=box.querySelector(".sum-chart-svg");
    if(host) CH.hover(host, CH.series(rows), []);
  }
}
function selectGroupButton(button,selected){
  button.classList.toggle("on",selected); button.setAttribute("aria-pressed",String(selected));
}
/* 分组维度切换 */
document.querySelectorAll("#dateGroupTabs .vtab").forEach(t=>t.onclick=()=>{
  if(dateGroup===t.dataset.g) return;
  dateGroup=t.dataset.g;
  document.querySelectorAll("#dateGroupTabs .vtab").forEach(x=>selectGroupButton(x,x===t));
  dateSort=dateGroup==="date"?{key:"date",dir:-1}:{key:"amount",dir:-1};
  renderDateSummary();
});
/* 时间维度页的时间范围 */
/* 时间维度页的时间范围：快捷按钮的选中态跟着一起走 */
let dateQuick="all";
function paintDateQuick(){
  document.querySelectorAll("#dateCtrl [data-dr]").forEach(x=>x.classList.toggle("on", x.dataset.dr===dateQuick));
}
function setDateRange(a,b,quick){
  dateRange={a:a||"",b:b||""};
  $("dateRangeA").value=a||""; $("dateRangeB").value=b||"";
  dateQuick = quick===undefined ? ((a||b)?"custom":"all") : quick;
  paintDateQuick();
  renderDateSummary();
}
document.querySelectorAll("#dateCtrl [data-dr]").forEach(b=>b.onclick=()=>{
  const today=new Date(), q=b.dataset.dr;
  const f=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  const yest=f(new Date(today.getFullYear(),today.getMonth(),today.getDate()-1));   // 昨天（今天及以后不可选）
  if(q==="all") setDateRange("","",q);
  else if(q==="7") setDateRange(f(new Date(today.getFullYear(),today.getMonth(),today.getDate()-7)),yest,q);
  else if(q==="30") setDateRange(f(new Date(today.getFullYear(),today.getMonth(),today.getDate()-30)),yest,q);
  else if(q==="cm"){ const a=f(new Date(today.getFullYear(),today.getMonth(),1)); setDateRange(a,yest<a?a:yest,q); }
  else if(q==="lm") setDateRange(f(new Date(today.getFullYear(),today.getMonth()-1,1)),f(new Date(today.getFullYear(),today.getMonth(),0)),q);
});
$("dateRangeA").onchange=()=>{ dateRange.a=$("dateRangeA").value; dateQuick="custom"; paintDateQuick(); renderDateSummary(); };
$("dateRangeB").onchange=()=>{ dateRange.b=$("dateRangeB").value; dateQuick="custom"; paintDateQuick(); renderDateSummary(); };
paintDateQuick();

/* --- 汇总：店铺 / 链接筛选（复用通用多选组件） --- */
function updateShopBtn(){ $("dateShopBtn").textContent=dateShops.size?`🏪 ${dateShops.size} 家店铺`:"🏪 全部店铺"; }
$("dateShopBtn").onclick=e=>{
  e.stopPropagation();
  const map=new Map();
  for(const r of ROWS){ const s=r["店铺名称"]||""; map.set(s,(map.get(s)||0)+1); }
  const items=[...map.entries()].sort((a,b)=>String(a[0]).localeCompare(String(b[0]),"zh")).map(([v,n])=>({value:v,label:v||"(空)",count:n}));
  mpOpen({title:"选择店铺（不选 = 全部店铺）",items:items,sel:dateShops,anchor:"#dateShopBtn",onOk:sel=>{ dateShops=sel; updateShopBtn(); renderDateSummary(); }});
};
function updateLinkBtn(){ $("dateLinkBtn").textContent=dateLinks.size?`🔗 ${dateLinks.size} 个链接`:"🔗 所有链接"; }
$("dateLinkBtn").onclick=e=>{
  e.stopPropagation();
  const map=new Map();
  for(const r of ROWS){
    const code=r["店铺款式编码"]||"";
    if(!map.has(code)) map.set(code,{n:0,name:r["商品名称"]||""});
    map.get(code).n++;
  }
  const items=[...map.entries()].sort((a,b)=>String(a[0]).localeCompare(String(b[0]),"zh")).map(([v,o])=>({value:v,label:(v||"(空)")+" "+(o.name||""),count:o.n}));
  mpOpen({title:"选择链接（不选 = 所有链接）",items:items,sel:dateLinks,anchor:"#dateLinkBtn",onOk:sel=>{ dateLinks=sel; updateLinkBtn(); renderDateSummary(); }});
};

/* --- 平衡投产：点击任意行 / 汇总行 弹出计算过程 --- */
function showRoiPop(d,label,x,y){
  const rate=d.amount?Math.round((d.ad+d.profit)/d.amount*1e5)/1e5:NaN;
  const roi=(isNaN(rate)||rate<=0)?NaN:Math.round(1/rate*100)/100;
  const pop=$("roiPop");
  pop.innerHTML=`<div class="phead"><span class="title">平衡投产 · ${esc(label)}</span></div>
  <div style="padding:10px 14px;font-size:12.5px;line-height:2">
    <div>成交金额：<b>${fmtMoney(d.amount)}</b></div>
    <div>推广费用：<b>${fmtMoney(d.ad)}</b>　净利润：<b><span class="${d.profit>=0?"pos":"neg"}">${fmtMoney(d.profit)}</span></b></div>
    <div>扣推广利润率 =（推广费 + 净利润）÷ 成交额 = <b>${isNaN(rate)?"—":rate.toFixed(5)}</b></div>
    <div style="margin-top:6px;font-size:14px">平衡投产 = 1 ÷ ${isNaN(rate)?"—":rate.toFixed(5)} = <b style="color:var(--accent);font-size:16px">${isNaN(roi)?"—":roi.toFixed(2)}</b></div>
    ${isNaN(roi)?`<div style="color:var(--text3);font-size:var(--fs-xs);margin-top:4px">${[d.amount,d.ad,d.profit].every(Number.isFinite)?"成交额或扣推广利润率未达到计算条件":"数据不足，需要完整的成交金额、净利润和推广费"}</div>`:""}
  </div>`;
  pop.style.display="flex";
  const pw=pop.offsetWidth||300, ph=pop.offsetHeight||180;
  pop.style.left=Math.max(8,Math.min(x+10,window.innerWidth-pw-10))+"px";
  pop.style.top=Math.max(8,Math.min(y+10,window.innerHeight-ph-10))+"px";
}
/* --- 平衡投产：仅点击"平衡投产"单元格（含汇总行）时弹出计算过程 --- */
/* 汇总表：点单元格钻取 / 点表头排序 */
$("dateSumTableWrap").addEventListener("click",e=>{
  const lc=e.target.closest(".linkcell");
  if(lc){
    e.stopPropagation();
    const v=lc.dataset.val, d=lc.dataset.drill;
    if(d==="dayShops") openView({base:ROWS,stack:[{kind:"date",date:v}],group:"shop",sort:{key:"amount",dir:-1}});
    else if(d==="shopLinks") openView({base:ROWS,stack:[{kind:"shop",shop:v}],group:"date",sort:{key:"date",dir:1}});
    else if(d==="linkDays") openView({base:ROWS,stack:[{kind:"link",code:v}],shops:[lc.dataset.store],group:"date",sort:{key:"date",dir:1}});
    return;
  }
  const th=e.target.closest("th[data-sk]"); if(!th) return;
  if(dateSort.key===th.dataset.sk) dateSort.dir*=-1;
  else dateSort={key:th.dataset.sk,dir:th.dataset.sk==="date"||th.dataset.sk==="shops"?1:-1};
  renderDateSummary();
});
$("dateSumTableWrap").addEventListener("click",e=>{
  const cell=e.target.closest("td.roicell");
  if(!cell) return;
  const table=$("dateSumTable");
  let d,label;
  const tr=cell.closest("tr");
  if(cell.closest("tbody")&&table._sumRows){
    const idx=[...table.querySelector("tbody").children].indexOf(tr);
    d=table._sumRows[idx]; label=d?d.label:null;
  } else if(table._sumTot){
    d=table._sumTot; label="全部汇总";
  }
  if(d) showRoiPop(d,label,e.clientX,e.clientY);
});
document.addEventListener("mousedown",e=>{
  const pop=$("roiPop");
  if(pop.style.display!=="flex") return;
  if(e.target.closest&&!pop.contains(e.target)&&!e.target.closest("td.roicell,#dRoiVal")) pop.style.display="none";
});

/* ================= 统一抽屉：Scope + Subject + View =================
   所有入口（明细单元格 / 汇总钻取 / 台账卡片）都只调 openView()，
   差异全部收敛成「默认配置」：base 行集 + subject 主体 + group 分组 + sort 排序。
*/
let V=null;
const V_GROUPS=[["row","明细"],["date","按天"],["shop","按店铺"],["link","按链接"]];
const V_AGG_DRILL={date:"dayShops",shop:"shopLinks",link:"linkDays"};

function vNewScope(){ return {a:"",b:"",shops:new Set(),links:new Set(),kw:""}; }
function vTop(){ return V&&V.stack.length?V.stack[V.stack.length-1]:null; }
function vSubj(col,value){
  const v=String(value==null?"":value);
  if(col==="店铺款式编码") return {kind:"link",code:v};
  if(col==="商品名称") return {kind:"title",title:v};
  if(col==="店铺名称") return {kind:"shop",shop:v};
  if(col==="日期") return {kind:"date",date:v};
  return {kind:"cell",col:col,value:v};
}
function vAdjId(){
  const f=vTop(); if(!f) return "";
  if(f.kind==="link") return String(f.code||"");
  if(f.kind==="title") return String(V.tabId||"");
  return "";
}
function vShopMatch(r,s){
  const raw=r["店铺名称"]||"";
  if(raw===s) return true;
  if(window.__ops) return false;
  const sp=window.splitShop?window.splitShop(raw):null;
  return !!(sp&&sp.shop===s);
}
function vCrumb(f){
  const p=[];
  if(f.date) p.push("📅 "+f.date);
  if(f.shop) p.push("🏪 "+f.shop);
  if(f.code) p.push("🔗 "+f.code);
  if(f.kind==="title") p.push("🛒 "+String(f.title||"").slice(0,16));
  if(f.kind==="cell") p.push("「"+dispName(f.col)+"」"+f.value);
  return p.join(" · ")||"—";
}
function vFrameRows(){
  const f=vTop(); let rows=V.base||[];
  if(!f) return rows;
  if(f.kind==="cell") rows=rows.filter(r=>(r[f.col]||"")===(f.value||""));
  if(f.date) rows=rows.filter(r=>(r["日期"]||"")===f.date);
  if(f.shop) rows=rows.filter(r=>vShopMatch(r,f.shop));
  if(f.code){const code=String(f.code).trim().toLowerCase(); rows=rows.filter(r=>String(r["店铺款式编码"]||"").trim().toLowerCase()===code);}
  if(f.kind==="title"){
    rows=rows.filter(r=>(r["商品名称"]||"")===f.title);
    if(V.tabId) rows=rows.filter(r=>(r["店铺款式编码"]||"")===V.tabId);
  }
  return rows;
}
function vRows(){
  let rows=vFrameRows();
  const s=V.scope;
  if(s.a) rows=rows.filter(r=>(r["日期"]||"")>=s.a);
  if(s.b) rows=rows.filter(r=>(r["日期"]||"")<=s.b);
  if(s.shops.size) rows=rows.filter(r=>s.shops.has(r["店铺名称"]||""));
  if(s.links.size) rows=rows.filter(r=>s.links.has(r["店铺款式编码"]||""));
  const kw=(s.kw||"").trim().toLowerCase();
  if(kw) rows=rows.filter(r=>[r["店铺名称"],r["店铺款式编码"],r["商品名称"],r["日期"]].join(" ").toLowerCase().indexOf(kw)>=0);
  return rows;
}

/* ---------- 入口：只给默认配置 ---------- */
function openView(cfg){
  const stack=(cfg.stack||[]).filter(Boolean).map(f=>Object.assign({},f));
  if(!stack.length) return;
  V={
    base:cfg.base||ROWS,
    stack:stack,
    group:cfg.group||"row",
    view:cfg.view||"table",
    sort:Object.assign({key:"日期",dir:1},cfg.sort||{}),
    page:1, allFields:false, codes:null, tabId:null,
    fullMode:"daily", fullField:"", fullRange:{a:"",b:""},
    fullWatch:new Set(["商品销售数据-商品销售金额(扣退)","利润-经营利润","利润-其中：推广费","经营利润-占比"].filter(h=>HEADERS.includes(h))),
    fullOpenDates:new Set(), fullFocusDate:"", fullKeyword:"", fullShowEmpty:false, fullChangedOnly:false,
    scope:vNewScope(), onClose:cfg.onClose
  };
  if(cfg.shops) V.scope.shops=new Set(cfg.shops);
  const f=vTop();
  if(f.kind==="title"){
    const codes=[...new Set(V.base.filter(r=>(r["商品名称"]||"")===f.title).map(r=>r["店铺款式编码"]||""))].filter(Boolean).sort((a,b)=>a.localeCompare(b,"zh"));
    V.codes=codes; V.tabId=codes[0]||"";
  }
  /* 没有利润数据但有调整记录 → 直接落记录视图（台账场景） */
  if(!vRows().length && vAdjId()){
    const rs=window.__rec?window.__rec.list(vAdjId()):[];
    if(rs.length) V.view="records";
  }
  $("dDateA").value=""; $("dDateB").value=""; $("dKw").value="";
  $("overlay").style.display="block";
  $("drawer").classList.add("open");
  renderV();
}
/* 明细表单元格点击（沿用旧签名）：主体定位照常，但不继承主表筛选——抽屉内可看条件外的条目 */
function openDrawer(col,value){
  openView({base:ROWS,stack:[vSubj(col,value)],group:"row",sort:{key:"日期",dir:1}});
}
/* 台账 / 记录卡：链接主体，默认表格（无利润数据则记录视图） */
function openRecPanel(id,options={}){
  const detail=options.detailRows;
  openView({base:ROWS,stack:[{kind:"link",code:String(id||"").trim()}],group:detail?"row":"date",
    sort:detail?{key:"日期",dir:-1}:{key:"date",dir:1},shops:options.shops,onClose:options.onClose});
}
function closeDrawer(){
  const onClose=V?.onClose;
  $("drawer").classList.remove("open");
  $("overlay").style.display="none";
  V=null;
  if(onClose) setTimeout(onClose,0);
}

/* ---------- 渲染 ---------- */
function renderV(){
  if(!V) return;
  const f=vTop();
  const rows=vRows();
  const adjId=vAdjId();
  window.__promo?.drawer(rows,adjId);
  const recs=(adjId&&window.__rec)?window.__rec.list(adjId):[];

  /* 面包屑 */
  const crumb=$("dBase");
  if(V.stack.length>1){
    crumb.style.display="flex";
    crumb.innerHTML=V.stack.map((s,i)=>`<span class="crumb${i===V.stack.length-1?" cur":""}" data-ci="${i}" title="点击返回该层">${esc(vCrumb(s))}</span>`).join('<span class="csep">›</span>');
  }else{ crumb.style.display="none"; crumb.innerHTML=""; }

  /* 主体头部 */
  const thumb=$("dThumb");
  thumb.style.display="none";
  const dates=[...new Set(rows.map(r=>r["日期"]||""))].filter(Boolean).sort();
  const shopsN=[...new Set(rows.map(r=>r["店铺名称"]||""))].filter(Boolean);
  const codesN=[...new Set(rows.map(r=>r["店铺款式编码"]||""))].filter(Boolean);
  let tag="",val="";
  if(f.kind==="cell"){ tag=`「${dispName(f.col)}」的全部数据`; val=f.value; }
  else if(f.kind==="date"){ tag="📅 日期"; val=f.date; }
  else if(f.kind==="shop"||f.kind==="shopDay"){ tag=f.kind==="shopDay"?"📅 当天 · 🏪 店铺":"🏪 店铺"; val=f.shop; }
  else if(f.kind==="link"){ tag="🔗 链接ID"; val=f.code; }
  else if(f.kind==="title"){ tag="🛒 商品标题"; val=f.title; }
  $("dTag").textContent=tag;
  $("dVal").innerHTML=esc(val||"—")+(val?`<span class="cpy" data-cpy="${esc(val)}" title="点击复制">⧉</span>`:"");

  const info=$("dInfo");
  info.style.display="flex";
  if(f.kind==="link"||f.kind==="title"){
    const img=(adjId&&window.imgOf&&window.imgOf(adjId,rows[0]?.店铺名称))||(rows.find(r=>r["图片"])||{})["图片"]||"";
    if(img){ thumb.src=img; thumb.style.display="block"; }
    const titles=[...new Set(rows.map(r=>r["商品名称"]||"").filter(Boolean))];
    const ttl=titles[0]||(window.__rec?window.__rec.title(recs[0]):"");
    const shopTxt=shopsN.length?shopsN.join("、"):(window.__rec&&recs[0]?window.__rec.label(recs[0]):"");
    info.innerHTML=`<span>🏪 店铺：${esc(shopTxt||"—")}</span>`
      +(f.kind==="link"
        ? `<span title="${esc(ttl)}">🛒 ${esc(ttl.length>26?ttl.slice(0,26)+"…":ttl)}</span>`
        : `<span>🏷 链接ID：${esc(codesN.join("、")||"—")}</span>`)
      +(dates.length?`<span>📅 ${esc(dates.length>1?dates[0]+" ~ "+dates[dates.length-1]+"（"+dates.length+" 天）":dates[0])}</span>`:"")
      +(recs.length?`<span style="color:var(--accent)">🎯 ${recs.length} 次调整</span>`:"")
      +(adjId?`<span class="cpy" data-cpy="${esc(adjId)}" title="复制链接ID">⧉ 复制ID</span>`:"");
  }else{
    info.innerHTML=`<span>🧾 <b>${rows.length.toLocaleString()}</b> 行</span>`
      +`<span>📅 ${esc(dates.length?(dates.length>1?dates[0]+" ~ "+dates[dates.length-1]:" "+dates[0]):"—")}（${dates.length} 天）</span>`
      +(shopsN.length?`<span>🏪 ${shopsN.length} 家店铺</span>`:"")
      +(codesN.length?(f.kind==="link"?"":`<span>🔗 ${codesN.length} 个链接</span>`):"");
  }

  /* 标题多编码 tab */
  const tabs=$("dTabs");
  if(f.kind==="title"&&V.codes&&V.codes.length>1){
    tabs.style.display="flex";
    tabs.innerHTML=`<span class="dtabhint">该标题下 ${V.codes.length} 个链接ID：</span>`+V.codes.map(c=>`<span class="dtab${c===V.tabId?" on":""}" data-tab="${esc(c)}">${esc(c||"(空)")}</span>`).join("");
  }else tabs.style.display="none";

  /* 调整条 */
  if(window.renderDAdj){
    if(adjId) window.renderDAdj(adjId, (rows[0]||{}).商品名称||"", (window.splitShop?window.splitShop((rows[0]||{})["店铺名称"]||"").shop:""), (window.splitShop?window.splitShop((rows[0]||{})["店铺名称"]||"").platform:""));
    else window.renderDAdj("","","","");
  }

  /* 工具条：视图 / 指标 / 分组 */
  const canChart=window.__chart?window.__chart.series(rows).length>=2:false;
  const canRec=recs.length>0;
  const vs=$("dViewSw");
  vs.innerHTML=`<span class="vs${V.view==="table"?" on":""}" data-dv="table">📋 表格</span>`
    +`<span class="vs${V.view==="chart"?" on":""}${canChart?"":" off"}" data-dv="chart"${canChart?"":' title="至少 2 天数据才能画图"'}>📈 图表</span>`
    +(canRec?`<span class="vs${V.view==="records"?" on":""}" data-dv="records">📝 记录${recs.length>1?" "+recs.length:""}</span>`:"");
  const mb=$("dMetBox");
  if(V.view==="chart"&&window.__chart){ mb.style.display="flex"; mb.innerHTML=window.__chart.chips(); }
  else { mb.style.display="none"; mb.innerHTML=""; }
  const gs=$("dGrpSw");
  gs.style.display=V.view==="records"?"none":"";
  gs.innerHTML=V_GROUPS.map(([k,l])=>`<span class="vs${V.group===k?" on":""}" data-dg="${k}">${l}</span>`).join("");
  $("dFields").style.display=(V.group==="row"&&V.view==="table")?"":"none";
  $("dFields").textContent=V.allFields?"📋 返回表格":"📋 全部字段";
  $("dBack").style.display=V.stack.length>1?"":"none";

  /* 筛选条 */
  const fr=$("dFilterRow");
  fr.style.display=V.view==="records"?"none":"";
  $("dDateA").value=V.scope.a; $("dDateB").value=V.scope.b; $("dKw").value=V.scope.kw;
  $("dShopBtn").textContent=V.scope.shops.size?`🏪 ${V.scope.shops.size} 家店铺`:"🏪 全部店铺";
  $("dLinkBtn").textContent=V.scope.links.size?`🔗 ${V.scope.links.size} 个链接`:"🔗 全部链接";

  /* 汇总条 */
  const ct=computeTotals(rows);
  const roi=calcRoi(ct.sm,ct.ad,ct.pf);
  if(!rows.length){
    $("dSub").innerHTML=`<span style="color:var(--amber)">${adjId?"利润报表里没有这条链接的数据":"当前条件下没有数据"}</span>`
      +(recs.length?`<span>· ${recs.length} 条调整记录仍可查看</span>`:"")
      +(recs.length?`<span id="dRoiVal" style="display:none"></span>`:"");
  }else{
  $("dSub").innerHTML=`<span>共 <b>${rows.length}</b> 行${(V.scope.a||V.scope.b)?` · 已筛日期`:""}</span>`
    +`<span>成交金额 <b>${fmtMoney(ct.sm)}</b></span><span>商品成本 <b>${fmtMoney(ct.sc)}</b></span>`
    +`<span>净利润 <b style="${ct.pf>=0?"":"color:var(--green)"}">${fmtMoney(ct.pf)}</b></span>`
    +`<span>毛利润 <b style="${ct.gl>=0?"":"color:var(--green)"}">${fmtMoney(ct.gl)}</b></span>`
    +`<span>推广费用 <b>${fmtMoney(ct.ad)}</b></span>`
    +`<span>平衡投产 <b id="dRoiVal" style="color:var(--accent);cursor:pointer" title="点击查看计算过程">${isNaN(roi)?"—":roi.toFixed(2)}</b></span>`;
  }
  const rv=$("dRoiVal");
  if(rv) rv.onclick=e=>{ e.stopPropagation(); showRoiPop({amount:ct.sm,ad:ct.ad,profit:ct.pf},(val||"")+"（抽屉汇总）",e.clientX,e.clientY); };

  /* 内容 */
  $("dPager").innerHTML="";
  if(V.view==="records"){
    $("dBody").innerHTML=`<div class="rp-sec">调整时间线（${recs.length} 条，最新在上）</div>`
      +`<div class="rp-list">${recs.map(window.__rec.card).join("")}</div>`;
    return;
  }
  if(V.view==="chart"){
    const CH=window.__chart;
    const _s=CH.series(rows), _mk=CH.marks(V);
    $("dBody").innerHTML=`<div class="dchart">${CH.svg(_s,{marks:_mk,h:320})}</div>`;
    if(CH.hover){
      const host=$("dBody").querySelector(".dchart");
      if(host) CH.hover(host,_s,_mk);
    }
    return;
  }
  if(!rows.length){
    $("dBody").innerHTML=`<div class="rphint" style="margin:18px">当前条件下没有利润数据。${recs.length?"该链接有 "+recs.length+" 条调整记录，可切到「记录」查看。":"可能是还没导入利润表，或这条链接不在报表里。"}</div>`;
    return;
  }
  if(V.group==="row") vTableRows(rows); else vTableAgg(rows);
}

/* ---------- 单链接：按日字段浏览与单字段趋势 ---------- */
function lfNumber(v){
  const s=String(v==null?"":v).trim().replace(/[¥￥元,，\s]/g,"").replace(/%$/,"");
  return s&&/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)?Number(s):NaN;
}
function lfIsNumericField(col,rows){
  if(MONEY_COLS.has(col)||PCT_COLS.has(col)) return true;
  if(/日期|时间|编码|\bid\b|名称|标题|图片|链接|规格|类目|状态|描述|备注|地址|型号/i.test(col)) return false;
  const vals=(rows||[]).map(r=>String(r[col]??"").trim()).filter(Boolean);
  if(!vals.length||!vals.every(v=>!Number.isNaN(lfNumber(v)))) return false;
  return /金额|成本|利润|推广|费|率|占比|数量|销量|库存|价格|产出|收入|退款|订单|点击|访客|转化/i.test(col)||vals.length>0;
}
function lfIsPercentField(col,rows){
  return PCT_COLS.has(col)||(rows||[]).some(r=>/%$/.test(String(r[col]||"").trim()));
}
function lfFormatValue(col,value){
  const s=String(value==null?"":value).trim(); if(!s) return "—";
  if(MONEY_COLS.has(col)) return fmtMoney(value);
  if(PCT_COLS.has(col)) return fmtPct(value);
  return s;
}
function lfFormatDelta(col,delta,pct){
  if(!Number.isFinite(delta)) return "—";
  const sign=delta>0?"+":delta<0?"−":"";
  const mag=Math.abs(delta);
  if(pct) return sign+mag.toFixed(2)+" 个百分点";
  if(MONEY_COLS.has(col)) return sign+fmtMoney(mag);
  return sign+mag.toLocaleString("zh-CN",{maximumFractionDigits:2});
}
function lfSameValue(col,a,b,numeric){
  if(numeric){ const x=lfNumber(a),y=lfNumber(b); if(Number.isFinite(x)&&Number.isFinite(y)) return Math.abs(x-y)<1e-9; }
  return String(a??"")===String(b??"");
}
function lfDateKeys(rows){ return [...new Set((rows||[]).map(r=>String(r["日期"]||"").slice(0,10)).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)))].sort(); }
function lfShiftDate(date,days){ const d=new Date(date+"T00:00:00"); d.setDate(d.getDate()+days); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }
function lfAxisValue(col,n,pct){
  if(pct) return n.toFixed(1)+"%";
  if(MONEY_COLS.has(col)) return "¥"+(Math.abs(n)>=10000?(n/10000).toFixed(1)+"万":n.toLocaleString("zh-CN",{maximumFractionDigits:0}));
  return Math.abs(n)>=10000?(n/10000).toFixed(1)+"万":n.toLocaleString("zh-CN",{maximumFractionDigits:1});
}
function lfFieldChart(rows,col){
  const pct=lfIsPercentField(col,rows);
  const pts=(rows||[]).map(r=>({date:String(r["日期"]||"").slice(0,10),value:lfNumber(r[col])})).filter(p=>p.date&&Number.isFinite(p.value)).sort((a,b)=>a.date.localeCompare(b.date));
  if(pts.length<2) return `<div class="lf-chart-empty">至少需要两个有值的日期才能绘制趋势（当前 ${pts.length} 个）</div>`;
  const W=920,H=260,L=82,R=20,T=18,B=38;
  const times=pts.map(p=>Date.parse(p.date+"T00:00:00")), t0=times[0], t1=times[times.length-1];
  let lo=Math.min(...pts.map(p=>p.value)),hi=Math.max(...pts.map(p=>p.value));
  if(lo===hi){ const pad=Math.abs(lo)*.08||1; lo-=pad; hi+=pad; } else { const pad=(hi-lo)*.08; lo-=pad; hi+=pad; }
  const x=i=>L+(W-L-R)*(times[i]-t0)/((t1-t0)||1);
  const y=v=>T+(H-T-B)*(1-(v-lo)/(hi-lo));
  let grid="";
  for(let i=0;i<=4;i++){
    const yy=T+(H-T-B)*i/4, val=hi-(hi-lo)*i/4;
    grid+=`<line x1="${L}" y1="${yy.toFixed(1)}" x2="${W-R}" y2="${yy.toFixed(1)}" class="lf-grid"/>`;
    grid+=`<text x="${L-9}" y="${(yy+4).toFixed(1)}" text-anchor="end" class="lf-axis">${esc(lfAxisValue(col,val,pct))}</text>`;
  }
  const paths=[]; let segment=[];
  const flush=()=>{ if(segment.length>1) paths.push(`<path d="${segment.map((p,j)=>`${j?"L":"M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}" class="lf-line"/>`); segment=[]; };
  for(let i=0;i<pts.length;i++){
    if(i&&((times[i]-times[i-1])/86400000)>1.5) flush();
    segment.push({x:x(i),y:y(pts[i].value)});
  }
  flush();
  const labels=[...new Set([0,Math.floor((pts.length-1)/2),pts.length-1])].map(i=>`<text x="${x(i).toFixed(1)}" y="${H-12}" text-anchor="middle" class="lf-axis">${esc(pts[i].date.slice(5))}</text>`).join("");
  const circles=pts.map((p,i)=>`<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="3.5" class="lf-point"><title>${esc(p.date)} · ${esc(lfFormatValue(col,p.value))}</title></circle>`).join("");
  const adjId=vAdjId();
  const adjDates=adjId&&window.__rec?window.__rec.list(adjId).map(r=>String(r.time||"").slice(0,10)).filter(d=>d>=pts[0].date&&d<=pts[pts.length-1].date):[];
  const markers=adjDates.map(d=>{
    const t=Date.parse(d+"T00:00:00"), xx=L+(W-L-R)*(t-t0)/((t1-t0)||1);
    return `<g class="lf-adj-marker" data-adj-open="${esc(adjId)}"><line x1="${xx.toFixed(1)}" y1="${T}" x2="${xx.toFixed(1)}" y2="${H-B}" class="lf-adj-line"/><circle cx="${xx.toFixed(1)}" cy="${T+5}" r="4" class="lf-adj-dot"/><title>${esc(d)} · 投放调整（点击查看记录）</title></g>`;
  }).join("");
  return `<div class="lf-chart">${markers?'<div class="lf-chart-legend"><i></i>投放调整日</div>':''}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(dispName(col))} 按日变化趋势">${grid}${markers}${paths.join("")}${circles}${labels}</svg></div>`;
}
function lfTrendRows(rows,col,range){
  const asc=(rows||[]).filter(r=>{
    const d=String(r["日期"]||"").slice(0,10);
    return d&&(!range.a||d>=range.a)&&(!range.b||d<=range.b);
  }).sort((a,b)=>String(a["日期"]||"").localeCompare(String(b["日期"]||"")));
  let prev=null;
  return asc.map(r=>{
    const value=String(r[col]??"").trim(), numeric=lfIsNumericField(col,rows), n=lfNumber(value);
    let change="—", changed=false;
    if(value&&prev){
      if(numeric&&Number.isFinite(n)&&Number.isFinite(prev.n)) change=lfFormatDelta(col,n-prev.n,lfIsPercentField(col,rows));
      else { changed=value!==prev.value; change=changed?"内容有变化":"未变化"; }
    }
    const item={row:r,date:String(r["日期"]||"").slice(0,10),value,n,change,changed};
    if(value) prev={value,n};
    return item;
  });
}
function lfFieldTrend(rows){
  const dates=lfDateKeys(rows);
  if(!HEADERS.includes(V.fullField)) V.fullField=["利润-经营利润","商品销售数据-商品销售金额(扣退)","利润-其中：推广费"].find(h=>HEADERS.includes(h))||HEADERS.find(h=>lfIsNumericField(h,rows))||HEADERS[0]||"";
  const col=V.fullField;
  const filtered=lfTrendRows(rows,col,V.fullRange);
  const numeric=lfIsNumericField(col,rows), pct=lfIsPercentField(col,rows);
  const valid=filtered.filter(x=>x.value);
  const first=valid[0],last=valid[valid.length-1];
  let summary="";
  if(first&&last){
    summary=`<div class="lf-kpi"><span>区间起点 · ${esc(first.date)}</span><b>${esc(lfFormatValue(col,first.value))}</b></div>`
      +`<div class="lf-kpi"><span>区间终点 · ${esc(last.date)}</span><b>${esc(lfFormatValue(col,last.value))}</b></div>`;
    if(numeric&&valid.length>1&&Number.isFinite(first.n)&&Number.isFinite(last.n)){
      const d=last.n-first.n, rate=first.n>0?` · ${(d/first.n*100>0?"+":"")}${(d/first.n*100).toFixed(1)}%`:"";
      summary+=`<div class="lf-kpi"><span>首尾变化</span><b class="${d>0?"pos":d<0?"neg":""}">${esc(lfFormatDelta(col,d,pct))}${esc(rate)}</b></div>`;
    }else if(!numeric){
      const changes=filtered.filter(x=>x.changed).length;
      summary+=`<div class="lf-kpi"><span>内容变化</span><b>${changes} 次</b></div>`;
    }
  }else summary=`<div class="lf-chart-empty">所选日期范围内，这个字段没有可用数据。</div>`;
  const records=filtered.slice().reverse().map(item=>{
    const mark=(vAdjId()&&window.adjDateMark)?window.adjDateMark(vAdjId(),item.date):"";
    const val=item.value?lfFormatValue(col,item.value):"—";
    const change=item.value?item.change:"—";
    const cls=item.change.startsWith("+")?"pos":item.change.startsWith("−")?"neg":item.changed?"lf-changed":"";
    return `<tr><td>${esc(item.date)}${mark}</td><td class="lf-value${numeric?" num":""}">${esc(val)}</td><td class="${cls}${numeric?" num":""}">${esc(change)}</td></tr>`;
  }).join("");
  const datesLine=dates.length?`数据范围：${esc(dates[0])} ~ ${esc(dates[dates.length-1])} · ${dates.length} 个有数据日期`:"当前无日期数据";
  return `<div class="lf-trend-summary">${summary}</div>`
    +(numeric?lfFieldChart(filtered.map(x=>x.row),col):`<div class="lf-text-hint">文本字段不绘制数值曲线；下表会标出内容发生变化的日期。</div>`)
    +`<div class="lf-table-meta">${datesLine} · 当前范围 ${valid.length} 个有效值</div>`
    +`<div class="lf-table-scroll"><table class="lf-table"><thead><tr><th>日期</th><th class="${numeric?"num":""}">${esc(dispName(col))}</th><th class="${numeric?"num":""}">${numeric?"较上一有值日期":"变化"}</th></tr></thead><tbody>${records||'<tr><td colspan="3" class="lf-no-data">没有可显示的数据</td></tr>'}</tbody></table></div>`;
}
function lfApplyDailyFilters(){
  const body=$("dBody"); if(!body) return;
  const kw=(V.fullKeyword||"").trim().toLowerCase(), only=!!V.fullChangedOnly, showEmpty=!!V.fullShowEmpty;
  let shown=0;
  body.querySelectorAll(".lf-day").forEach(day=>{
    let count=0;
    day.querySelectorAll(".lf-field").forEach(field=>{
      const text=(field.dataset.header+" "+field.dataset.value).toLowerCase();
      const ok=(!kw||text.includes(kw))&&(showEmpty||field.dataset.empty!=="1")&&(!only||field.dataset.changed==="1");
      field.hidden=!ok; if(ok) count++;
    });
    const active=!!kw||only;
    day.hidden=active&&count===0;
    if(!day.hidden) shown++;
  });
  const none=body.querySelector(".lf-no-results");
  if(none) none.hidden=shown>0;
}
function lfJumpToDate(wanted,step){
  const dates=lfDateKeys(vRows()); if(!dates.length) return;
  let target="";
  if(typeof step==="number"){
    const current=dates.includes(V.fullFocusDate)?V.fullFocusDate:dates[dates.length-1];
    const i=dates.indexOf(current); target=dates[Math.max(0,Math.min(dates.length-1,i+step))];
  }else if(wanted==="latest") target=dates[dates.length-1];
  else if(!wanted) target=dates.includes(V.fullFocusDate)?V.fullFocusDate:dates[dates.length-1];
  else if(dates.includes(wanted)) target=wanted;
  else{
    const t=Date.parse(String(wanted||"")+"T00:00:00");
    target=dates.reduce((best,d)=>Math.abs(Date.parse(d+"T00:00:00")-t)<Math.abs(Date.parse(best+"T00:00:00")-t)?d:best,dates[0]);
    if(wanted) toast(`该日期没有记录，已定位到最近的有数据日期：${target}`);
  }
  V.fullMode="daily"; V.fullFocusDate=target; V.fullOpenDates.add(target); renderV();
  requestAnimationFrame(()=>{ const card=document.getElementById("lf-day-"+target); if(card){card.open=true;card.scrollIntoView({behavior:"smooth",block:"center"});} });
}
function lfDayGroups(rows){
  const groups=new Map();
  for(const r of rows){
    const d=String(r["日期"]||"").slice(0,10);
    if(!groups.has(d)) groups.set(d,[]);
    groups.get(d).push(r);
  }
  return groups;
}
function dayField(rows,col){
  if(rows.length===1) return rows[0][col]??"";
  const sum=c=>rows.reduce((n,r)=>n+toNum(r[c]),0);
  if(MONEY_COLS.has(col)){ const n=sum(col); return Number.isFinite(n)?n:""; }
  if(PCT_COLS.has(col)){ const base=sum(SALES_COL), part=sum(RATE_BASE[col]); return base&&Number.isFinite(part)?part/base*100+"%":""; }
  return [...new Set(rows.map(r=>r[col]).filter(v=>v!=null&&v!==""))].join("、");
}
function lfRenderDaily(rows){
  const dates=lfDateKeys(rows), desc=dates.slice().reverse(), map=lfDayGroups(rows);
  if(!V.fullFocusDate&&dates.length) V.fullFocusDate=dates[dates.length-1];
  const numeric=new Set(HEADERS.filter(h=>lfIsNumericField(h,rows)));
  const watch=HEADERS.filter(h=>V.fullWatch.has(h)).slice(0,4);
  const recs=(vAdjId()&&window.__rec)?window.__rec.list(vAdjId()):[];
  const adjDates=new Set(recs.map(r=>String(r.time||"").slice(0,10)).filter(Boolean));
  const recent=dates.slice(-12).reverse();
  const rail=recent.map(d=>`<button type="button" class="lf-day-chip${d===V.fullFocusDate?" on":""}${adjDates.has(d)?" has-adj":""}" data-lf-datejump="${esc(d)}" title="${adjDates.has(d)?"当天有投放调整 · ":""}${esc(d)}">${esc(d.slice(5))}${adjDates.has(d)?'<i></i>':""}</button>`).join("");
  const cards=desc.map(d=>{
    const day=map.get(d), prevIndex=dates.indexOf(d)-1, prior=map.get(dates[prevIndex])||[];
    let changedCount=0;
    const fields=day.map((r,i)=>{
      const matches=prior.filter(row=>row["店铺名称"]===r["店铺名称"]);
      const prev=matches.length===1?matches[0]:null;
      const label=day.length>1?`<h4>明细 ${i+1} · ${esc(r["店铺名称"]||"店铺未填")}</h4>`:"";
      return label+'<div class="lf-fields">'+HEADERS.map(h=>{
      const value=String(r[h]??"").trim(), previous=prev?String(prev[h]??"").trim():"";
      const changed=!!prev&&!lfSameValue(h,value,previous,numeric.has(h)); if(changed) changedCount++;
      return `<div class="lf-field" data-header="${esc(h)}" data-value="${esc(value)}" data-empty="${value?"0":"1"}" data-changed="${changed?"1":"0"}">`
        +`<span class="lf-field-name">${esc(dispName(h))}</span><span class="lf-field-value">${esc(lfFormatValue(h,value))}</span>`
        +(changed?`<span class="lf-change-tag" title="与上一有数据日期 ${esc(dates[prevIndex])} 不同">有变化</span>`:`<span class="lf-field-muted">${prev?"未变化":""}</span>`)
        +`</div>`;
      }).join("")+"</div>";
    }).join("");
    const watchHtml=watch.map(h=>`<span class="lf-watch-item"><i>${esc(dispName(h))}</i><b>${esc(lfFormatValue(h,dayField(day,h)))}</b></span>`).join("");
    const mark=(vAdjId()&&window.adjDateMark)?window.adjDateMark(vAdjId(),d):"";
    return `<details class="lf-day" id="lf-day-${esc(d)}" data-lf-date="${esc(d)}"${V.fullOpenDates.has(d)?" open":""}>`
      +`<summary><span class="lf-day-date">${esc(d)}</span>${mark}<span>${day.length} 行 · 净利润 ${fmtMoney(dayField(day,"利润-经营利润"))}</span><span class="lf-day-change">${changedCount?changedCount+" 项变化":""}</span>`
      +`<span class="lf-watch-line">${watchHtml||'<span class="lf-watch-empty">可在“关注字段”中设置摘要</span>'}</span><span class="lf-chevron">⌄</span></summary>`
      +fields+"</details>";
  }).join("");
  return `<div class="lf-shell"><div class="lf-sticky">`
    +`<div class="lf-tabs"><button type="button" class="lf-tab on" data-lf-mode="daily">每日字段</button><button type="button" class="lf-tab" data-lf-mode="trend">字段趋势</button><span class="lf-count">${dates.length} 个有数据日期</span></div>`
    +`<div class="lf-nav"><button type="button" class="btn" data-lf-step="-1" title="更早一个有数据日期">‹ 更早</button><input id="lfDayJump" type="date" min="${dates[0]||""}" max="${dates[dates.length-1]||""}" value="${esc(V.fullFocusDate||"")}"><button type="button" class="btn" data-lf-step="1" title="较新一个有数据日期">较新 ›</button><button type="button" class="btn ghost" data-lf-latest>最近</button><span class="lf-nav-hint">${V.fullFocusDate?esc(V.fullFocusDate):"选择日期跳转"}</span></div>`
    +`<div class="lf-date-rail">${rail||'<span class="lf-watch-empty">暂无日期</span>'}</div>`
    +`<div class="lf-tools"><input id="lfFieldSearch" type="search" placeholder="搜索字段名或内容…" value="${esc(V.fullKeyword)}"><button type="button" class="btn" id="lfWatchBtn">关注字段${watch.length?` · ${watch.length}`:""}</button>`
    +`<label class="lf-check"><input id="lfShowEmpty" type="checkbox" ${V.fullShowEmpty?"checked":""}>显示空字段</label><label class="lf-check"><input id="lfChangedOnly" type="checkbox" ${V.fullChangedOnly?"checked":""}>只看变化</label>`
    +`<button type="button" class="btn ghost" data-lf-action="expand">全部展开</button><button type="button" class="btn ghost" data-lf-action="collapse">全部折叠</button></div></div>`
    +`<div class="lf-day-list">${cards||'<div class="lf-no-data">暂无日期数据</div>'}</div><div class="lf-no-results" hidden>没有符合条件的字段。</div></div>`;
}
function lfRenderTrend(rows){
  const dates=lfDateKeys(rows);
  if(!V.fullField||!HEADERS.includes(V.fullField)) V.fullField=["利润-经营利润","商品销售数据-商品销售金额(扣退)","利润-其中：推广费"].find(h=>HEADERS.includes(h))||HEADERS.find(h=>lfIsNumericField(h,rows))||HEADERS[0]||"";
  const col=V.fullField;
  const opts=HEADERS.map(h=>`<option value="${esc(h)}"${h===col?" selected":""}>${esc(dispName(h))}</option>`).join("");
  const trend=lfTrendRows(rows,col,V.fullRange);
  const body=lfFieldTrend(rows);
  return `<div class="lf-shell"><div class="lf-sticky"><div class="lf-tabs"><button type="button" class="lf-tab" data-lf-mode="daily">每日字段</button><button type="button" class="lf-tab on" data-lf-mode="trend">字段趋势</button><span class="lf-count">逐日查看，不做日聚合</span></div>`
    +`<div class="lf-trend-controls"><label>字段<select id="lfTrendField">${opts}</select></label><label>开始<input id="lfTrendA" type="date" min="${dates[0]||""}" max="${dates[dates.length-1]||""}" value="${esc(V.fullRange.a)}"></label><label>结束<input id="lfTrendB" type="date" min="${dates[0]||""}" max="${dates[dates.length-1]||""}" value="${esc(V.fullRange.b)}"></label><button type="button" class="btn ghost" data-lf-range="all">全部</button><button type="button" class="btn ghost" data-lf-range="30">近30天</button><button type="button" class="btn ghost" data-lf-range="90">近90天</button></div></div>`
    +`<div class="lf-trend-body">${body}</div></div>`;
}
function renderLinkFieldExperience(rows){
  const body=$("dBody");
  body.innerHTML=V.fullMode==="trend"?lfRenderTrend(rows):lfRenderDaily(rows);
  if(V.fullMode!=="trend") lfApplyDailyFilters();
  $("dPager").innerHTML="";
}
/* ---------- 表格：逐行 ---------- */
function vTableRows(rows){
  const f=vTop(), adjId=vAdjId();
  const sorted=[...rows].sort((a,b)=>cmpValues(V.sort.key,a[V.sort.key],b[V.sort.key],V.sort.dir,false));
  const size=100;
  const maxPage=Math.max(1,Math.ceil(sorted.length/size));
  if(V.page>maxPage) V.page=maxPage;
  const slice=sorted.slice((V.page-1)*size,V.page*size);
  const body=$("dBody");

  if(V.allFields && (f.kind==="link"||f.kind==="title")){
    renderLinkFieldExperience(rows);
    return;
  }
  if(V.allFields){
    let h="";
    for(const r of slice){
      const dmk=(adjId&&window.adjDateMark)?window.adjDateMark(adjId,r["日期"]):"";
      h+=`<div class="rowcard${dmk?" has-adj":""}"><div class="rdate">${esc(r["日期"]||"")}${dmk}　${esc(r["店铺名称"]||"")}　${esc(r["店铺款式编码"]||"")}${r["店铺款式编码"]?`<span class="cpy" data-cpy="${esc(r["店铺款式编码"])}" title="复制编码">⧉</span>`:""}</div><div class="kv">`;
      for(const hd of HEADERS){
        const v=r[hd]||""; if(v==="") continue;
        h+=`<div class="item" title="${esc(hd)}: ${esc(v)}">${esc(dispName(hd))}：<b>${esc(v)}</b></div>`;
      }
      h+=`</div></div>`;
    }
    const ct=computeTotals(rows), ctRoi=calcRoi(ct.sm,ct.ad,ct.pf);
    body.innerHTML=(h||'<div style="padding:30px;text-align:center;color:var(--text3)">无数据</div>')
      +`<div class="sumcard"><span>汇总（${ct.count.toLocaleString()} 行）</span>
      <span>成交金额 ${fmtMoney(ct.sm)}</span><span>商品成本 ${fmtMoney(ct.sc)}</span>
      <span class="${ct.pf>=0?"pos":"neg"}">净利润 ${fmtMoney(ct.pf)}</span>
      <span class="${ct.gl>=0?"pos":"neg"}">毛利润 ${fmtMoney(ct.gl)}</span>
      <span>推广费用 ${fmtMoney(ct.ad)}</span>
      <span>平衡投产 <b style="color:var(--accent)">${isNaN(ctRoi)?"—":ctRoi.toFixed(2)}</b></span></div>`;
    return;
  }

  /* 列裁剪：主体已经交代的信息不再重复 */
  /* 记录页的明细表按原始表头顺序排，不吃明细表固定列把「图片/店铺款式编码」提前的顺序（v3.7.0） */
  let cols=visibleCols.filter(c=>HEADERS.includes(c)).sort((a,b)=>HEADERS.indexOf(a)-HEADERS.indexOf(b));
  if(f.kind==="link"||f.kind==="title") cols=cols.filter(c=>c==="日期"||!["店铺名称","店铺款式编码","商品名称","图片"].includes(c));
  else if(f.kind==="cell") cols=cols.filter(c=>c!==f.col);
  else if(f.kind==="shop"||f.kind==="shopDay") cols=cols.filter(c=>c!=="店铺名称");
  else if(f.kind==="date") cols=cols.filter(c=>c!=="日期");
  if(!cols.length) cols=visibleCols.slice(0,6);

  let h="<table><thead><tr>";
  for(const c of cols){
    const arrow=V.sort.key===c?`<span class="arrow">${V.sort.dir>0?"▲":"▼"}</span>`:`<span class="arrow" style="opacity:.25">⇅</span>`;
    const isNum=MONEY_COLS.has(c)||PCT_COLS.has(c);
    h+=`<th class="${isNum?"num":""}" data-dcol="${esc(c)}" draggable="true" style="cursor:pointer" title="拖动调整列顺序 / 点击排序"><span class="hwrap"><span title="${esc(c)}">${esc(dispName(c))}</span>${arrow}</span><span class="rz" data-rz="${esc(c)}" title="拖动调整列宽"></span></th>`;
  }
  h+="</tr></thead><tbody>";
  for(const r of slice){
    const dmk=(adjId&&window.adjDateMark)?window.adjDateMark(adjId,r["日期"]):"";
    h+=dmk?'<tr class="has-adj">':"<tr>";
    for(const c of cols){
      const v=r[c]??"";
      if(c==="图片"){
        h+= v?`<td><img class="thumb" src="${esc(v)}" loading="lazy" data-img="${esc(v)}" data-imgfail="thumb"></td>`
             :`<td><div class="thumb-ph">无图</div></td>`;
        continue;
      }
      const numCls=MONEY_COLS.has(c)||PCT_COLS.has(c)?" num":"";
      let inner;
      if(MONEY_COLS.has(c)) inner=`<span class="${moneyCls(v)}">${fmtMoney(v)}</span>`;
      else if(PCT_COLS.has(c)) inner=`<span class="pct">${fmtPct(v)}</span>`;
      else inner=esc(v)+(COPY_COLS.has(c)&&v?`<span class="cpy" data-cpy="${esc(v)}" title="点击复制">⧉</span>`:"");
      if(dmk&&c==="日期") inner+=dmk;
      h+=`<td class="${numCls}${CLICK_COLS.has(c)&&v?" clickable":""}"${CLICK_COLS.has(c)&&v?` data-store="${esc(r.店铺名称||'')}" data-clickcol="${esc(c)}" data-clickval="${esc(v)}"`:""}>${inner}</td>`;
    }
    h+="</tr>";
  }
  h+="</tbody>";
  const dt=computeTotals(rows);
  h+="<tfoot><tr>";
  cols.forEach((c,idx)=>{
    const numCls=MONEY_COLS.has(c)||PCT_COLS.has(c)?" num":"";
    const label=idx===0?`<span class="sumlabel">汇总（${dt.count.toLocaleString()} 行）</span>`:totalCell(c,dt);
    h+=`<td class="${numCls}">${label}</td>`;
  });
  h+="</tr></tfoot></table>";
  if(fixedLayout){
    h=h.replace("<table>",'<table class="fixed" style="table-layout:fixed;width:'+Math.max(sumColWidths(),body.clientWidth)+'px"><colgroup>'+cols.map(c=>`<col style="width:${colWidths[c]||120}px">`).join("")+"</colgroup>");
  }
  body.innerHTML=h;
  $("dPager").innerHTML=`<span>共 ${sorted.length} 行</span>
    <button class="btn" id="dPrev" ${V.page<=1?"disabled":""}>‹ 上一页</button>
    <span>${V.page} / ${maxPage}</span>
    <button class="btn" id="dNext" ${V.page>=maxPage?"disabled":""}>下一页 ›</button>`;
  const pv=$("dPrev"),nx=$("dNext");
  if(pv) pv.onclick=()=>{ V.page--; renderV(); };
  if(nx) nx.onclick=()=>{ V.page++; renderV(); };
}

/* ---------- 表格：聚合 ---------- */
function vAggCols(group){
  if(group==="shop") return [{key:"shop",label:"店铺",drill:"shopLinks"},...SHOP_SUM_COLS.slice(1)];
  if(group==="link") return [{key:"code",label:"链接ID",drill:"linkDays"},{key:"name",label:"链接标题"},{key:"shops",label:"店铺",shops:true},...SHOP_SUM_COLS.slice(1)];
  return [{key:"date",label:"日期",drill:"dayShops"},{key:"shops",label:"店铺",shops:true},...SHOP_SUM_COLS.slice(1)];
}
function vTableAgg(rows){
  const group=V.group;
  const keyCol=group==="shop"?"店铺名称":group==="link"?"店铺款式编码":"日期";
  const arr=aggregateBy(rows,keyCol);
  const cols=vAggCols(group);
  const unit=group==="shop"?"家店铺":group==="link"?"个链接":"天";
  /* 主体是链接（或标题下某编码）时，首列日期后挂「改过」标记 */
  const aid=(typeof vAdjId==="function")?vAdjId():"";
  const markFn=(aid&&window.adjDateMark)?(r=>window.adjDateMark(aid,r.key)):null;
  $("dBody").innerHTML=`<div class="tablewrap sumtable"><table id="dSumTable"></table></div>`;
  renderSumTable("dSumTable",cols,arr,V.sort,`汇总（${arr.length} ${unit} · ${rows.length.toLocaleString()} 行）`,markFn);
}

/* ---------- 多选弹窗（店铺 / 链接 通用） ---------- */
function mpOpen(cfg){
  let pop=document.getElementById("mpPop");
  if(!pop){
    pop=document.createElement("div");
    pop.className="popover"; pop.id="mpPop";
    pop.style.cssText="min-width:300px;max-width:340px;display:none;flex-direction:column";
    document.body.appendChild(pop);
    document.addEventListener("mousedown",e=>{
      const p=document.getElementById("mpPop");
      if(p&&p.style.display==="flex"&&!p.contains(e.target)&&!e.target.closest("#dShopBtn,#dLinkBtn,#dateShopBtn,#dateLinkBtn,#lgShopBtn,#aiShopBtn")) p.style.display="none";
    });
  }
  let sel=new Set(cfg.sel||[]);
  const items=cfg.items||[];
  pop.innerHTML=`<div class="phead"><span class="title">${esc(cfg.title||"选择")}</span></div>`
    +`<div class="psearch"><input id="mpSearch" placeholder="搜索…"></div>`
    +`<div class="plist" id="mpList"></div>`
    +`<div style="padding:8px 10px;border-top:1px solid var(--border);display:flex;gap:6px"><button class="btn" id="mpAll">全选</button><button class="btn" id="mpNone">清空</button><button class="btn primary" id="mpOk" style="margin-left:auto">应用</button></div>`;
  const list=pop.querySelector("#mpList");
  const draw=kw=>{
    const k=(kw||"").toLowerCase();
    const arr=k?items.filter(o=>String(o.label).toLowerCase().indexOf(k)>=0):items;
    list.innerHTML=arr.map(o=>`<label class="pitem"><input type="checkbox" data-mv="${esc(o.value)}" ${sel.has(o.value)?"checked":""}><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(o.label)}">${esc(o.label)}</span>${o.count!=null?`<span style="color:var(--text3);font-size:11px">${o.count} 行</span>`:""}</label>`).join("")
      ||'<div style="padding:14px;text-align:center;color:var(--text3)">无匹配</div>';
  };
  draw("");
  pop.querySelector("#mpSearch").oninput=e=>draw(e.target.value.trim());
  list.onchange=e=>{
    const cb=e.target.closest("input[data-mv]"); if(!cb) return;
    if(cb.checked) sel.add(cb.dataset.mv); else sel.delete(cb.dataset.mv);
  };
  pop.querySelector("#mpAll").onclick=()=>{ items.forEach(o=>sel.add(o.value)); draw(pop.querySelector("#mpSearch").value.trim()); };
  pop.querySelector("#mpNone").onclick=()=>{ sel.clear(); draw(pop.querySelector("#mpSearch").value.trim()); };
  pop.querySelector("#mpOk").onclick=()=>{ pop.style.display="none"; (cfg.onOk||function(){})(sel); };
  pop.style.display="flex";
  const ref=(cfg.anchor||"").match(/^#?(.+)$/)[1];
  const el0=document.getElementById(ref);
  const r=el0?el0.getBoundingClientRect():{left:80,top:80,bottom:100};
  pop.style.left=Math.max(8,Math.min(r.left,window.innerWidth-350))+"px";
  pop.style.top=Math.min(r.bottom+6,window.innerHeight-360)+"px";
}

/* ---------- 抽屉内交互 ---------- */
$("dViewSw").addEventListener("click",e=>{
  const t=e.target.closest(".vs"); if(!t||!V) return;
  if(t.classList.contains("off")){ toast("至少需要 2 天数据才能画折线图"); return; }
  if(V.view===t.dataset.dv) return;
  V.view=t.dataset.dv; V.page=1; renderV();
});
$("dGrpSw").addEventListener("click",e=>{
  const t=e.target.closest(".vs"); if(!t||!V) return;
  const g=t.dataset.dg; if(V.group===g) return;
  V.group=g; V.page=1;
  V.sort = g==="row"?{key:"日期",dir:1}:g==="date"?{key:"date",dir:1}:{key:"amount",dir:-1};
  renderV();
});
$("dFields").onclick=()=>{ if(!V) return; V.allFields=!V.allFields; renderV(); };
/* 单链接字段浏览器：日期跳转、关注字段、筛选和趋势范围 */
$("dBody").addEventListener("click",e=>{
  if(!V) return;
  const mode=e.target.closest("[data-lf-mode]");
  if(mode){ V.fullMode=mode.dataset.lfMode; renderV(); return; }
  const jump=e.target.closest("[data-lf-datejump]");
  if(jump){ lfJumpToDate(jump.dataset.lfDatejump); return; }
  if(e.target.closest("[data-lf-step]")){ lfJumpToDate("",Number(e.target.closest("[data-lf-step]").dataset.lfStep)); return; }
  if(e.target.closest("[data-lf-latest]")){ lfJumpToDate("latest"); return; }
  const action=e.target.closest("[data-lf-action]");
  if(action){
    const open=action.dataset.lfAction==="expand";
    $("dBody").querySelectorAll("details.lf-day").forEach(card=>{ card.open=open; if(open)V.fullOpenDates.add(card.dataset.lfDate); else V.fullOpenDates.delete(card.dataset.lfDate); });
    return;
  }
  const range=e.target.closest("[data-lf-range]");
  if(range){
    if(range.dataset.lfRange==="all") V.fullRange={a:"",b:""};
    else{
      const dates=lfDateKeys(vRows()); if(!dates.length) return;
      const end=dates[dates.length-1], days=Number(range.dataset.lfRange);
      const start=lfShiftDate(end,-days+1); V.fullRange={a:dates[0]>start?dates[0]:start,b:end};
    }
    V.fullMode="trend"; renderV(); return;
  }
  if(e.target.closest("#lfWatchBtn")){
    mpOpen({title:"选择关注字段（最多展示前 4 项）",items:HEADERS.map(h=>({value:h,label:dispName(h)})),sel:V.fullWatch,anchor:"#lfWatchBtn",onOk:sel=>{V.fullWatch=sel;renderV();}});
  }
});
$("dBody").addEventListener("input",e=>{
  if(!V||!e.target.matches("#lfFieldSearch")) return;
  V.fullKeyword=e.target.value; lfApplyDailyFilters();
});
$("dBody").addEventListener("change",e=>{
  if(!V) return;
  if(e.target.matches("#lfDayJump")){ lfJumpToDate(e.target.value); return; }
  if(e.target.matches("#lfShowEmpty")){ V.fullShowEmpty=e.target.checked; lfApplyDailyFilters(); return; }
  if(e.target.matches("#lfChangedOnly")){ V.fullChangedOnly=e.target.checked; lfApplyDailyFilters(); return; }
  if(e.target.matches("#lfTrendField")){ V.fullField=e.target.value; renderV(); return; }
  if(e.target.matches("#lfTrendA,#lfTrendB")){
    const a=$("lfTrendA").value,b=$("lfTrendB").value;
    if(a&&b&&a>b){ toast("开始日期不能晚于结束日期"); renderV(); return; }
    V.fullRange={a,b}; renderV();
  }
});
$("dBody").addEventListener("toggle",e=>{
  if(!V||!e.target.matches("details.lf-day")) return;
  const d=e.target.dataset.lfDate;
  if(e.target.open) V.fullOpenDates.add(d); else V.fullOpenDates.delete(d);
},true);
$("dBack").onclick=()=>{ if(!V||V.stack.length<2) return; V.stack.pop(); V.page=1; V.sort={key:"日期",dir:1}; V.allFields=false; renderV(); };
$("dBase").addEventListener("click",e=>{
  const c=e.target.closest(".crumb"); if(!c||!V) return;
  const i=+c.dataset.ci;
  if(i===V.stack.length-1) return;
  V.stack=V.stack.slice(0,i+1); V.page=1; V.sort={key:"日期",dir:1}; renderV();
});
$("dDateA").onchange=()=>{ if(!V) return; V.scope.a=$("dDateA").value; V.page=1; renderV(); };
$("dDateB").onchange=()=>{ if(!V) return; V.scope.b=$("dDateB").value; V.page=1; renderV(); };
document.addEventListener("click",e=>{
  const q=e.target.closest("[data-dq]"); if(!q||!V) return;
  const k=q.dataset.dq, d=new Date(), f=x=>`${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,"0")}-${String(x.getDate()).padStart(2,"0")}`;
  const yest=f(new Date(d.getFullYear(),d.getMonth(),d.getDate()-1));
  if(k==="all") V.scope.a=V.scope.b="";
  else if(k==="7"){ V.scope.a=f(new Date(d.getFullYear(),d.getMonth(),d.getDate()-7)); V.scope.b=yest; }
  else if(k==="30"){ V.scope.a=f(new Date(d.getFullYear(),d.getMonth(),d.getDate()-30)); V.scope.b=yest; }
  V.page=1; renderV();
});
let vKwTimer=null;
$("dKw").addEventListener("input",e=>{
  if(!V) return;
  clearTimeout(vKwTimer);
  vKwTimer=setTimeout(()=>{ if(!V) return; V.scope.kw=e.target.value; V.page=1; renderV(); },220);
});
$("dClear").onclick=()=>{
  if(!V) return;
  V.scope=vNewScope(); V.page=1; $("dKw").value=""; renderV(); toast("已清空抽屉筛选");
};
$("dShopBtn").onclick=()=>{
  if(!V) return;
  const rows=vFrameRows();
  const map=new Map();
  for(const r of rows){ const s=r["店铺名称"]||""; map.set(s,(map.get(s)||0)+1); }
  const items=[...map.entries()].sort((a,b)=>String(a[0]).localeCompare(String(b[0]),"zh")).map(([v,n])=>({value:v,label:v||"(空)",count:n}));
  mpOpen({title:"筛选店铺（不选=全部）",items:items,sel:V.scope.shops,anchor:"#dShopBtn",onOk:sel=>{ V.scope.shops=sel; V.page=1; renderV(); }});
};
$("dLinkBtn").onclick=()=>{
  if(!V) return;
  const rows=vFrameRows();
  const map=new Map();
  for(const r of rows){ const c=r["店铺款式编码"]||""; if(!map.has(c)) map.set(c,{n:0,name:r["商品名称"]||""}); map.get(c).n++; }
  const items=[...map.entries()].sort((a,b)=>String(a[0]).localeCompare(String(b[0]),"zh")).map(([v,o])=>({value:v,label:(v||"(空)")+" "+(o.name||""),count:o.n}));
  mpOpen({title:"筛选链接（不选=全部）",items:items,sel:V.scope.links,anchor:"#dLinkBtn",onOk:sel=>{ V.scope.links=sel; V.page=1; renderV(); }});
};
$("dTabs").addEventListener("click",e=>{
  const t=e.target.closest(".dtab"); if(!t||!V) return;
  if(V.tabId===t.dataset.tab) return;
  V.tabId=t.dataset.tab; V.page=1; V.fullOpenDates.clear(); V.fullFocusDate=""; renderV();
});
$("dBody").addEventListener("click",e=>{
  if(!V) return;
  const img=e.target.closest("img.thumb");
  if(img){ $("lightboxImg").src=img.dataset.img; $("lightbox").style.display="flex"; return; }
  const th=e.target.closest("#dBody th[data-dcol]");
  if(th){
    const c=th.dataset.dcol;
    V.sort=(V.sort.key===c)?{key:c,dir:-V.sort.dir}:{key:c,dir:1};
    V.page=1; renderV(); return;
  }
  const sk=e.target.closest("#dBody th[data-sk]");
  if(sk){
    const k=sk.dataset.sk;
    V.sort=(V.sort.key===k)?{key:k,dir:-V.sort.dir}:{key:k,dir:(k==="date"||k==="shops"||k==="shop"||k==="code"||k==="name")?1:-1};
    renderV(); return;
  }
  const roi=e.target.closest("td.roicell");
  if(roi){
    const table=$("dSumTable");
    let d=null,label=null;
    if(table&&roi.closest("tbody")&&table._sumRows){
      const tr=roi.closest("tr");
      const idx=[...table.querySelector("tbody").children].indexOf(tr);
      d=table._sumRows[idx]; label=d?d.label:null;
    }else if(table&&table._sumTot){ d=table._sumTot; label="汇总"; }
    if(d) showRoiPop(d,label||"",e.clientX,e.clientY);
    return;
  }
  const lc=e.target.closest(".linkcell");
  if(lc){
    const v=lc.dataset.val, d=lc.dataset.drill, cur=vTop();
    /* 已经在同一主体里，不再重复下钻 */
    if(d==="shopLinks"&&cur&&cur.shop===v) return;
    if(d==="linkDays"&&cur&&cur.code===v) return;
    if(d==="dayShops"&&cur&&cur.date===v) return;
    if(d==="shopLinks"){ V.stack.push(cur&&cur.date?{kind:"shopDay",date:cur.date,shop:v}:{kind:"shop",shop:v}); }
    else if(d==="linkDays"){ V.stack.push({kind:"link",code:v,shop:lc.dataset.store||cur?.shop}); }
    else if(d==="dayShops"){ V.stack.push({kind:"date",date:v}); }
    else return;
    V.page=1; V.sort={key:"日期",dir:1}; V.allFields=false; renderV(); return;
  }
  const cl=e.target.closest("[data-clickcol]");
  if(cl){
    const col=cl.dataset.clickcol, val=cl.dataset.clickval;
    if(!col) return;
    V.stack.push(vSubj(col,val));
    V.page=1; V.sort={key:"日期",dir:1}; renderV(); return;
  }
});

/* ================= 事件绑定 ================= */
// 表头：排序 + 筛选
$("thead").addEventListener("click",e=>{
  const ficon=e.target.closest(".ficon");
  if(ficon){ e.stopPropagation(); showFilterPop(ficon, ficon.dataset.f); return; }
  const th=e.target.closest("th"); if(!th) return;
  const c=th.dataset.col; if(!c) return;
  if(sort.col===c) sort.dir=-sort.dir; else sort={col:c,dir:1};
  page=1; updateSortInfo(); render();
});
// 列宽拖拽调整（主表 + 抽屉通用）
document.addEventListener("mousedown",e=>{
  const rz=e.target.closest(".rz"); if(!rz) return;
  e.preventDefault(); e.stopPropagation();
  const col=rz.dataset.rz;
  const inDrawer=!!rz.closest("#dBody");
  if(!fixedLayout){
    visibleCols.forEach(c=>{
      const th=inDrawer
        ?document.querySelector('#dBody th[data-dcol="'+c.replace(/"/g,'')+'"]')
        :document.querySelector('#thead th[data-col="'+c.replace(/"/g,'')+'"]');
      if(th) colWidths[c]=th.offsetWidth;
    });
    fixedLayout=true;
    if(inDrawer) renderV(); else renderTable();
  }
  const startW=colWidths[col]||120, startX=e.clientX;
  rz.classList.add("drag");
  document.body.style.cursor="col-resize"; document.body.style.userSelect="none";
  const move=ev=>{ setColWidth(col, Math.max(60, startW+ev.clientX-startX)); };
  const up=()=>{
    rz.classList.remove("drag");
    document.body.style.cursor=""; document.body.style.userSelect="";
    document.removeEventListener("mousemove",move); document.removeEventListener("mouseup",up);
  };
  document.addEventListener("mousemove",move);
  document.addEventListener("mouseup",up);
});
// 拖动表头调整列顺序（主表 + 抽屉通用）
let dragCol=null;
document.addEventListener("dragstart",e=>{
  const th=e.target.closest("th[data-col],th[data-dcol]"); if(!th) return;
  dragCol=th.dataset.col||th.dataset.dcol;
  th.classList.add("dragging");
  if(e.dataTransfer){ e.dataTransfer.effectAllowed="move"; try{e.dataTransfer.setData("text/plain",dragCol);}catch(_){} }
});
document.addEventListener("dragend",()=>{
  if(!dragCol) return;
  dragCol=null; dragDepth=0;
  const m=$("dropMask"); if(m) m.style.display="none";
  document.querySelectorAll("th.dragging").forEach(t=>t.classList.remove("dragging"));
});
document.addEventListener("dragover",e=>{
  if(!dragCol) return;
  const th=e.target.closest("th[data-col],th[data-dcol]");
  if(th&&(th.dataset.col||th.dataset.dcol)!==dragCol) e.preventDefault();
});
document.addEventListener("drop",e=>{
  e.preventDefault(); dragDepth=0; $("dropMask").style.display="none";
  const f=e.dataTransfer.files[0]; if(!f) return;
  if(!/\.(csv|xlsx|xlsm|txt)$/i.test(f.name)&&!/csv|sheet|excel/i.test(f.type||"")){ toast("请拖入 Excel 或 CSV 文件"); return; }
  impHandleFile(f);
});
document.addEventListener("dragend",()=>{
  dragCol=null;
  document.querySelectorAll("th.dragging").forEach(t=>t.classList.remove("dragging"));
});
function updateSortInfo(){
  const sel=$("sortColSel");
  const opts=[...DEFAULT_COLS.filter(c=>HEADERS.includes(c)&&c!=="图片"), ...HEADERS.filter(h=>!DEFAULT_COLS.includes(h))];
  sel.replaceChildren(...opts.map(c=>new Option(dispName(c),c)));
  sel.value=sort.col; if(sel.value!==sort.col){ sel.value=opts[0]; sort.col=opts[0]; }
  $("sortDirSel").value=String(sort.dir);
}
$("sortColSel").onchange=e=>{ sort={col:e.target.value,dir:sort.dir}; page=1; render(); };
$("sortDirSel").onchange=e=>{ sort.dir=parseInt(e.target.value,10)||1; page=1; render(); };
$("btnResetSort").onclick=()=>{ sort={...DEFAULT_SORT}; page=1; updateSortInfo(); render(); };

// 点击单元格 → 抽屉；点击图片 → 灯箱
$("tbody").addEventListener("click",e=>{
  if(e.target.closest("[data-clear-detail]")){ $("btnClearFilter").click(); return; }
  const img=e.target.closest("img.thumb");
  if(img){ $("lightboxImg").src=img.dataset.img; $("lightbox").style.display="flex"; return; }
  const td=e.target.closest("[data-clickcol]");
  if(td?.dataset.clickcol==="店铺款式编码") openRecPanel(td.dataset.clickval,{shops:[td.dataset.store],detailRows:true});
  else if(td) openDrawer(td.dataset.clickcol, td.dataset.clickval);
});
$("dateSumTable").addEventListener("click",e=>{
  if(e.target.closest("[data-import-summary]")) $("fileInput").click();
  if(e.target.closest("[data-clear-summary]")){ dateShops.clear(); dateLinks.clear(); updateShopBtn(); updateLinkBtn(); setDateRange("","","all"); }
});
// 搜索
let searchTimer=null;
$("searchInput").addEventListener("input",e=>{
  clearTimeout(searchTimer);
  searchTimer=setTimeout(()=>{ searchText=e.target.value; page=1; render(); },200);
});

// 清空筛选
$("btnClearFilter").onclick=()=>{ colFilters={}; searchText=""; $("searchInput").value=""; page=1; render(); toast("已清空全部筛选"); };

// 分页
$("pgFirst").onclick=()=>{page=1;renderTable();renderPager();};
$("pgPrev").onclick=()=>{page--;renderTable();renderPager();};
$("pgNext").onclick=()=>{page++;renderTable();renderPager();};
$("pgLast").onclick=()=>{page=(pageSize===999999?1:Math.max(1,Math.ceil(filtered.length/pageSize)));renderTable();renderPager();};
$("pageSize").onchange=e=>{pageSize=parseInt(e.target.value,10)||100;page=1;renderTable();renderPager();};

// 列选择器
$("btnCols").onclick=e=>{ e.stopPropagation(); const p=$("colPop"); if(p.style.display==="flex") hideColPop(); else showColPop(e.currentTarget); };
let fpopPressed=false;   // mousedown 时是否按在筛选弹窗内（日历重渲染会把节点移出 DOM，click 时 contains 判断会失灵）
document.addEventListener("mousedown",e=>{ fpopPressed=!!e.target.closest("#fpop"); });
document.addEventListener("click",e=>{
  if(!e.target.closest("#colPop")&&!e.target.closest("#btnCols")) hideColPop();
  const fp=document.getElementById("fpop");
  if(fp&&!fpopPressed&&!fp.contains(e.target)&&!e.target.closest(".ficon")) fp.remove();
});

/* 日期选择限制：今天及以后的日期不可选（原生 date 输入框 max=昨天） */
(function(){
  const yd=new Date(Date.now()-864e5);
  const ys=yd.getFullYear()+"-"+String(yd.getMonth()+1).padStart(2,"0")+"-"+String(yd.getDate()).padStart(2,"0");
  ["dateRangeA","dateRangeB","dDateA","dDateB"].forEach(id=>{
    const el=$(id); if(!el) return;
    el.max=ys;
    el.addEventListener("input",()=>{ if(el.value&&el.value>ys){ el.value=ys; el.dispatchEvent(new Event("change")); } });
  });
})();

// 导入
$("btnImport").onclick=()=>$("fileInput").click();
/* 主题切换（深/浅，localStorage 持久化） */
const ICON_MOON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>';
const ICON_SUN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.2M12 19.2v2.2M4.4 4.4l1.6 1.6M18 18l1.6 1.6M2.6 12h2.2M19.2 12h2.2M4.4 19.6 6 18M18 6l1.6-1.6"/></svg>';
function applyTheme(t){
  document.documentElement.dataset.theme=t;
  const label="切换浅色/深色主题";
  $("themeBtn").innerHTML=t==="light"?ICON_MOON:ICON_SUN;
  $("themeBtn").title=label;
  $("themeBtn").setAttribute("aria-label",label);
  try{ ST.set("gpv-theme",t); }catch(_){}
}
/* 未设置 data-theme 时页面走 :root 的浅色变量，所以缺省按浅色算，首次点击才会真正切到深色 */
$("themeBtn").onclick=()=>applyTheme((document.documentElement.dataset.theme||"light")==="dark"?"light":"dark");
try{ const savedTheme=ST.get("gpv-theme"); if(savedTheme==="light"||savedTheme==="dark") applyTheme(savedTheme); }catch(_){}
// 视图页签
document.querySelectorAll("#viewTabs .vtab").forEach(t=>t.onclick=()=>switchView(t.dataset.view));
// 空态的入口卡片：导入 / 一键抓取 / 拖放区，全部复用顶栏已有动作
document.addEventListener("click", e=>{
  const b=e.target.closest("[data-empty]"); if(!b) return;
  if(b.dataset.empty==="import"){ const fi=$("fileInput"); if(fi) fi.click(); }
  else if(b.dataset.empty==="jst"){ const jb=$("btnJst"); if(jb) jb.click(); }
});
$("fileInput").onchange=e=>{
  const f=e.target.files[0]; if(!f) return;
  impHandleFile(f);
  e.target.value="";
};
// 拖放
let dragDepth=0;
document.addEventListener("dragenter",e=>{
  if(dragCol) return; // 列顺序拖拽，不触发文件导入遮罩
  e.preventDefault();dragDepth++;$("dropMask").style.display="flex";});
document.addEventListener("dragleave",e=>{
  if(dragCol) return;
  e.preventDefault();if(--dragDepth<=0){dragDepth=0;$("dropMask").style.display="none";}});
document.addEventListener("dragover",e=>e.preventDefault());

// ESC 关闭
document.addEventListener("keydown",e=>{
  if(e.key==="Escape"){
    closeDrawer(); hideColPop();
    const fp=document.getElementById("fpop"); if(fp) fp.remove();
    const mp=document.getElementById("mpPop"); if(mp) mp.style.display="none";
    $("lightbox").style.display="none";
  }
});

/* ================= 调整记录模块（与利润数据按链接ID打通） ================= */
(function(){
"use strict";
const REC_KEY="adlog_records_v2", SHOP_KEY="adlog_shops_v1", IMG_KEY="adlog_linkimgs_v1", PREF_KEY="plb_prefs_v1", PLAN_KEY="adlog_plans_v1";
const PLANS={"PDD":["稳定成本推广","全店推广","其他"],"抖音":["乘方","全域自选","全域全店托管","其他"],"淘宝":["全站推广","关键词推广","其他"]};
const WINS=[[3,"3天"],[7,"7天"],[14,"14天"],[30,"30天"],[0,"全部"]];

const el=id=>document.getElementById(id);
const H=s=>String(s==null?"":s).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
const pad=n=>String(n).padStart(2,"0");
const today=()=>{if(window.__ops) return window.__ops.today(); const d=new Date();return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());};
function shiftDate(s,n){const p=String(s||"").split("-").map(Number);if(p.length<3||!p[0])return s;const d=new Date(p[0],p[1]-1,p[2]);d.setDate(d.getDate()+n);return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());}
function dayDiff(a,b){if(!a||!b)return 0;const pa=a.split("-").map(Number),pb=b.split("-").map(Number);if(pa.length<3||pb.length<3)return 0;return Math.round((new Date(pb[0],pb[1]-1,pb[2])-new Date(pa[0],pa[1]-1,pa[2]))/864e5);}
const norm=s=>String(s||"").trim().toLowerCase();
const fm=v=>Number.isFinite(v)?"¥"+Math.round(v).toLocaleString("zh-CN"):"—";
const fr=v=>isNaN(v)?"—":v.toFixed(2);

/* ---------- 本地数据 ---------- */
let recList=[], planList=[], ledgerOpen, ledgerRead=0, ledgerApplied=0;
const chromeLedger=window.ST?.backend==="chrome";
const ledgerChannel=!chromeLedger&&typeof BroadcastChannel!=="undefined"?new BroadcastChannel("adlog-ledger"):null;
function ledgerRows(raw){
  const rows=JSON.parse(raw||"[]");
  if(!Array.isArray(rows)) throw new Error("台账格式异常，请检查备份");
  return rows.map(row=>row.gstat==="未完成"?{...row,gstat:"进行中"}:row);
}
function openLedgerDb(){
  if(!ledgerOpen) ledgerOpen=new Promise((resolve,reject)=>{
    const req=indexedDB.open("adlog_ledger",1);
    req.onupgradeneeded=()=>{
      const legacy=[ledgerRows(ST.get(REC_KEY)),ledgerRows(ST.get(PLAN_KEY))];
      ["records","plans"].forEach((name,i)=>{
        const store=req.result.createObjectStore(name,{keyPath:"id"});
        const ids=new Set();
        for(const row of legacy[i]){
          let id=String(row.id??"");
          if(!id||ids.has(id)) id=newLedgerId();
          ids.add(id); store.add({...row,id});
        }
      });
    };
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  }).catch(error=>{ledgerOpen=null; throw error;});
  return ledgerOpen;
}
// 每个操作都读取同一事务内的最新版，只提交涉及的 ID。扩展与云同步共用写锁。
async function ledgerTransaction(change){
  if(chromeLedger){
    return navigator.locks.request("adlog-ledger",{mode:change?"exclusive":"shared"},async()=>{
      const kv=await chrome.storage.local.get([REC_KEY,PLAN_KEY]);
      const state={records:ledgerRows(kv[REC_KEY]),plans:ledgerRows(kv[PLAN_KEY])};
      const result=change?.(state);
      if(change){
        const patch={};
        for(const [key,rows] of [[REC_KEY,state.records],[PLAN_KEY,state.plans]]){
          const text=JSON.stringify(rows);
          if(text!==(kv[key]||"[]")) patch[key]=text;
        }
        if(Object.keys(patch).length) await chrome.storage.local.set(patch);
      }
      return {state,result};
    });
  }
  const db=await openLedgerDb();
  return new Promise((resolve,reject)=>{
    const names=["records","plans"], tx=db.transaction(names,change?"readwrite":"readonly");
    const state={}, original={}; let result, failure;
    for(const name of names){
      const req=tx.objectStore(name).getAll();
      req.onsuccess=()=>{
        state[name]=req.result;
        if(!change||!state.records||!state.plans) return;
        try{
          for(const n of names) original[n]=new Map(state[n].map(r=>[String(r.id),r]));
          result=change(state);
          for(const n of names){
            const store=tx.objectStore(n), old=original[n];
            for(const row of state[n]){
              const id=String(row.id);
              if(row!==old.get(id)) store.put({...row,id});
              old.delete(id);
            }
            for(const id of old.keys()) store.delete(id);
          }
        }catch(error){ failure=error; tx.abort(); }
      };
    }
    tx.oncomplete=()=>resolve({state,result});
    tx.onabort=()=>reject(failure||tx.error||new Error("台账写入中断，请重试"));
  });
}
function ledgerError(error){
  const msg="台账操作未完成："+(error.message||error);
  if(el("recModal").classList.contains("show")) hint(msg,true);
  toast(msg,"err");
}
function ledgerHandler(fn){
  return async function(event){
    try{ await fn(event); }catch(error){ ledgerError(error); }
  };
}
function formSubmit(fn){
  return ledgerHandler(async()=>{
    if(el("rmSave").disabled) return;
    el("rmSave").disabled=el("rmToList").disabled=true;
    try{ await fn(); }finally{ el("rmSave").disabled=el("rmToList").disabled=false; }
  });
}
async function loadLedger(change){
  const seq=++ledgerRead;
  const {state,result}=await ledgerTransaction(change);
  if(change) ledgerChannel?.postMessage("changed");
  if(seq>ledgerApplied){
    ledgerApplied=seq;
    recList=state.records; planList=state.plans; _ridx=null;
    renderPlanList(); refreshAll();
  }
  return result;
}
function editLedgerRow(rows,expected,patch){
  const i=rows.findIndex(r=>String(r.id)===String(expected.id));
  if(i<0||JSON.stringify(rows[i])!==JSON.stringify(expected)) throw new Error("其他页面已修改这条数据，请重新打开核对");
  if(patch) rows[i]={...rows[i],...patch,updatedAt:new Date().toISOString()};
  else rows.splice(i,1);
}
function importLedger(state,records,plans){
  const ids=new Set(state.records.map(r=>String(r.id)));
  const done=new Set(state.records.filter(r=>r.planId).map(r=>String(r.planId)));
  let add=0,addPlan=0;
  for(const r of records){
    if(!r?.linkId) continue;
    const id=String(r.id||newLedgerId());
    if(ids.has(id)||(r.planId&&done.has(String(r.planId)))) continue;
    ids.add(id); if(r.planId) done.add(String(r.planId));
    state.records.push({...r,id}); add++;
  }
  state.plans=state.plans.filter(p=>!done.has(String(p.id)));
  const pending=new Set(state.plans.map(p=>String(p.id)));
  for(const p of plans){
    if(!p?.linkId||!p.id) continue;
    const id=String(p.id);
    if(pending.has(id)||done.has(id)) continue;
    pending.add(id); state.plans.push({...p,id}); addPlan++;
  }
  return {add,addPlan};
}
const newLedgerId=()=>globalThis.crypto?.randomUUID?.()||Date.now()+"_"+Math.random().toString(36).slice(2);
let lgSelected=new Set();
let shops={"PDD":[],"抖音":[],"淘宝":[]};
try{ Object.assign(shops, JSON.parse(ST.get(SHOP_KEY)||"{}")); }catch(e){}
let prefs={win:7};
try{ Object.assign(prefs, JSON.parse(ST.get(PREF_KEY)||"{}")); }catch(e){}
const savePrefs=()=>{ try{ ST.set(PREF_KEY, JSON.stringify(prefs)); }catch(e){} };
let winDays=[0,3,7,14,30].includes(prefs.win)?prefs.win:7;

/* ---------- 视图设置：数据条 / 亏损行底色 / 行高（v3.7.0 起）
 * 存进已有的 plb_prefs_v1，不新增 localStorage 键，构建自检的调用计数因此不变。
 * 字段：dataBars(Boolean) / lossTint(Boolean) / density("compact"|"normal") */
dataBars = prefs.dataBars === true;
lossTint = prefs.lossTint !== false;
density = prefs.density === "compact" ? "compact" : "normal";
function viewPrefsSave(){ prefs.dataBars=dataBars; prefs.lossTint=lossTint; prefs.density=density; savePrefs(); }
function applyViewPrefs(){
  const w=$("tableWrap"); if(!w) return;
  w.classList.toggle("bars-on",dataBars);
  w.classList.toggle("loss-on",lossTint);
  w.classList.toggle("dense",density==="compact");
  const sw=$("swBars"); if(sw) sw.setAttribute("aria-checked",dataBars?"true":"false");
  const sl=$("swLoss"); if(sl) sl.setAttribute("aria-checked",lossTint?"true":"false");
  const dt=$("densTabs");
  if(dt) dt.querySelectorAll(".vtab").forEach(x=>x.classList.toggle("on",x.dataset.d===density));
  if(ROWS.length) renderTable(); else requestAnimationFrame(syncSticky);
}
function showViewPop(anchor){
  const pop=$("viewPop"); if(!pop) return;
  pop.style.display="flex";
  const r=anchor.getBoundingClientRect();
  let left=r.left-200; if(left<8) left=8;
  pop.style.left=left+"px"; pop.style.top=Math.min(r.bottom+6,innerHeight-260)+"px";
}
function hideViewPop(){ const p=$("viewPop"); if(p) p.style.display="none"; }
/* 点外面关闭「视图设置」：hideViewPop 在本模块闭包内，监听也必须挂在这里，放到全局会每次点击报 ReferenceError */
document.addEventListener("click",e=>{ if(!e.target.closest("#viewPop")&&!e.target.closest("#btnView")) hideViewPop(); });
$("btnView").onclick=e=>{ e.stopPropagation(); const p=$("viewPop"); if(p.style.display==="flex") hideViewPop(); else showViewPop(e.currentTarget); };
$("viewClose").onclick=hideViewPop;
$("swBars").onclick=()=>{ dataBars=!dataBars; viewPrefsSave(); applyViewPrefs(); };
$("swLoss").onclick=()=>{ lossTint=!lossTint; viewPrefsSave(); applyViewPrefs(); };
$("densTabs").onclick=e=>{ const t=e.target.closest(".vtab"); if(!t) return; density=t.dataset.d; viewPrefsSave(); applyViewPrefs(); };
(function stickyBoot(){
  const w=$("tableWrap");
  if(w) w.addEventListener("scroll",()=>{ w.classList.toggle("scrolled-x", w.scrollLeft>0); },{passive:true});
  window.addEventListener("resize",()=>requestAnimationFrame(syncSticky));
})();
applyViewPrefs();

/* ---------- 索引 ---------- */
let _ridx=null, _pidx=null, _pkey="";
let identityRows, directory;
function products(){
  if(identityRows!==ROWS){
    identityRows=ROWS;
    directory=window.__ops?.directory(ROWS);
  }
  return directory;
}
function recordKey(r){ return products()?.resolve(r)??norm(r.linkId); }
function rowKey(r){ return window.__ops?.rowKey(r)??norm(r.店铺款式编码); }
function storeScope(rec){
  const name=products()?.names.get(recordKey(rec));
  return name!==undefined?[name]:rec.shop?[shopLabel(rec)]:[];
}
function drawerRecords(id){
  const shops=V?.scope?.shops;
  const selected=shops?.size?[...shops]:vTop()?.shop?[vTop().shop]:[];
  if(!selected.length) return recsOf(id);
  const keys=new Set(selected.map(shop=>recordKey({linkId:id,shop})));
  return recsOf(id).filter(r=>keys.has(recordKey(r)));
}
function recIdx(){
  if(_ridx) return _ridx;
  const m=new Map();
  for(const r of recList){ const k=norm(r.linkId); if(!k) continue; if(!m.has(k)) m.set(k,[]); m.get(k).push(r); }
  for(const a of m.values()) a.sort((x,y)=>String(y.time||"").localeCompare(String(x.time||"")));
  _ridx=m; return m;
}
function recsOf(id){ const k=norm(id); return (k&&recIdx().get(k))||[]; }

/* ---------- 店铺解析：利润表店铺列格式为「平台-店铺」 ---------- */
const PLAT_ALIAS=[
  [["pdd","拼多多","pop","多多"],"PDD"],
  [["抖音","抖店","douyin","dy"],"抖音"],
  [["淘宝","天猫","taobao","tmall","tb"],"淘宝"]
];
function splitShop(raw){
  const s=String(raw||"").trim();
  if(!s) return {platform:"",shop:""};
  const m=s.match(/^([^\-－—_\/]{1,10})\s*[\-－—_\/]\s*(.+)$/);
  if(!m) return {platform:"",shop:s};
  const head=m[1].trim().toLowerCase(), tail=m[2].trim();
  for(const [keys,p] of PLAT_ALIAS){
    if(keys.some(k=>head===k||head.includes(k))) return {platform:p,shop:tail};
  }
  return {platform:"",shop:s};
}
window.splitShop=splitShop;
function shopLabel(r){
  if(!r) return "—";
  const p=String(r.platform||"").trim();
  const sp=splitShop(r.shop||"");
  const name=sp.shop||String(r.shop||"").trim();
  const plat=p||sp.platform;
  if(!name) return plat||"—";
  return plat?plat+"-"+name:name;
}

/* ---------- 链接图片：以链接ID为主键，导入 CSV 时自动归集 ---------- */
let linkImgs={};
try{ Object.assign(linkImgs, JSON.parse(ST.get(IMG_KEY)||"{}")); }catch(e){ linkImgs={}; }
const saveImgs=()=>{ try{ ST.set(IMG_KEY, JSON.stringify(linkImgs)); }catch(e){} };
const saveShops=()=>{ try{ ST.set(SHOP_KEY, JSON.stringify(shops)); }catch(e){} };

/* ---------- 内置备份：首次打开自动导入一次（之后一律以本地为准） ---------- */
const SEED_KEY="plb_seed_v1";
/* 旧版备份的商品图主键是「L:平台|链接ID」，统一收敛成纯链接ID */
function normImgKey(k){
  const s=String(k||"").trim();
  const m=s.match(/^L:[^|]*\|(.+)$/i);
  return (m?m[1]:s).trim().toLowerCase();
}
window.normImgKey=normImgKey;
async function seedOnce(){
  const sd=window.__SEED__;
  if(!sd) return;
  let done="";
  try{ done=ST.get(SEED_KEY)||""; }catch(e){}
  if(done==="1") return;
  const {add}=await loadLedger(s=>importLedger(s,sd.records||[],[]));
  if(sd.shops&&typeof sd.shops==="object"){
    for(const p of Object.keys(sd.shops)){
      const arr=Array.isArray(sd.shops[p])?sd.shops[p]:[];
      if(!Array.isArray(shops[p])) shops[p]=[];
      for(const s of arr){ if(s&&shops[p].indexOf(s)<0) shops[p].push(s); }
    }
  }
  if(sd.linkImgs&&typeof sd.linkImgs==="object"){
    for(const k of Object.keys(sd.linkImgs)){
      const v=String(sd.linkImgs[k]||"").trim(); if(!v) continue;
      const key=normImgKey(k);
      if(key&&!linkImgs[key]) linkImgs[key]=v;
    }
  }
  saveShops(); saveImgs();
  try{ ST.set(SEED_KEY,"1"); }catch(e){}
  window.__SEED_ADDED__=add;
}
const IMG_COLS=["图片","商品图片","主图","图片链接","商品主图","主图链接"];
const rowImg=r=>{ for(const k of IMG_COLS){ const v=String(r[k]||"").trim(); if(v) return v; } return ""; };
window.syncLinkImages=function(){
  if(!ROWS.length) return;
  let changed=false;
  for(const r of ROWS){
    const id=String(r["店铺款式编码"]||"").trim();
    const img=rowImg(r);
    if(!id||!img) continue;
    const key=rowKey(r);
    if(linkImgs[key]!==img){ linkImgs[key]=img; changed=true; }
  }
  if(changed) saveImgs();
};
function imgOf(linkId,shop){
  const key=recordKey({linkId,shop});
  if(linkImgs[key]) return linkImgs[key];
  if(products()?.byCode.get(norm(linkId))?.size>1) return "";
  const k=String(linkId||"").trim();
  if(!k) return "";
  if(linkImgs[k]) return linkImgs[k];
  const lk=k.toLowerCase();
  if(linkImgs[lk]) return linkImgs[lk];
  /* 兼容旧版备份键：L:平台|链接ID */
  for(const key of Object.keys(linkImgs)){
    if(/^L:/i.test(key)&&normImgKey(key)===lk&&linkImgs[key]) return linkImgs[key];
  }
  const r=ROWS.find(x=>norm(x["店铺款式编码"])===norm(k));
  return (r&&rowImg(r))||"";
}
window.imgOf=imgOf;
function profitIdx(){
  const key=ROWS.length+"|"+(HEADERS.join(","))+"|"+(ROWS[0]?ROWS[0]["店铺名称"]+ROWS[0]["日期"]:"");
  if(_pidx&&_pkey===key) return _pidx;
  const m=new Map();
  for(const r of ROWS){
    const k=rowKey(r); if(!k) continue;
    const d=String(r["日期"]||"").slice(0,10); if(!d) continue;
    const o={date:d,amt:toNum(r[SALES_COL]),prof:toNum(r["利润-经营利润"]),ad:toNum(r["利润-其中：推广费"])};
    if(!m.has(k)) m.set(k,[]);
    m.get(k).push(o);
  }
  for(const a of m.values()) a.sort((x,y)=>x.date.localeCompare(y.date));
  _pidx=m; _pkey=key; return m;
}

/* ---------- 效果计算 ---------- */
function agg(rows){
  let amt=0,prof=0,ad=0; const ds=new Set();
  for(const r of rows){ amt+=r.amt; prof+=r.prof; ad+=r.ad; ds.add(r.date); }
  const d=ds.size||1;
  return {amt,prof,ad,days:ds.size,roi:calcRoi(amt,ad,prof),pr:amt>0?prof/amt:NaN,avgAmt:amt/d,avgProf:prof/d,avgAd:ad/d};
}
function effect(rec){
  const rows=profitIdx().get(recordKey(rec));
  const adj=String(rec.time||"").slice(0,10);
  if(!rows||!rows.length||!adj) return null;
  const last=rows[rows.length-1].date;
  let prev,next,elapsed,complete=true;
  if(winDays>0){
    const ps=shiftDate(adj,-winDays), ne=shiftDate(adj,winDays+1);
    prev=rows.filter(r=>r.date>=ps&&r.date<adj);
    next=rows.filter(r=>r.date>adj&&r.date<ne&&r.date<today());
    /* 观察期按自然日算：数据覆盖到的最后一天与今天取较早者，某天无成交记录不算「未观察」 */
    const availEnd=shiftDate(last,1), todayEnd=today();
    const endLimit=availEnd<todayEnd?availEnd:todayEnd;
    elapsed=Math.max(0,Math.min(winDays,dayDiff(adj,endLimit)-1));
    complete=elapsed>=winDays;
  }else{
    prev=rows.filter(r=>r.date<adj);
    next=rows.filter(r=>r.date>adj&&r.date<today());
    elapsed=Math.max(0,dayDiff(adj,shiftDate(last,1)));
  }
  const p=agg(prev), n=agg(next);
  const overlap=recsOf(rec.linkId).some(other=>{
    if(other.id===rec.id || recordKey(other)!==recordKey(rec)) return false;
    const date=String(other.time||'').slice(0,10);
    return date && date<=last && (!winDays || Math.abs(dayDiff(adj,date))<=winDays);
  });
  return {prev:p,next:n,complete,elapsed,adj,overlap,ok:p.days>0&&n.days>0&&[p.prof,n.prof].every(Number.isFinite)};
}
function verdict(rec,m){
  const result=(k,t)=>({k,t,cls:'v-'+k});
  if(!m) return result('no',ROWS.length?'店铺或链接未匹配':'未导入数据');
  if(winDays&&!m.complete) return result('watch','观察中 '+m.elapsed+'/'+winDays+' 天');
  if(!m.ok || (winDays && (m.prev.days<winDays || m.next.days<winDays))) return result('no','前后数据不足');
  if(m.overlap) return result('watch','同期有其他调整');
  const {prev,next}=m, goal=rec.goal||'净利润';
  if(['新品测试','异常排查'].includes(goal)) return result('watch',goal+' · 人工复查');
  const rate=goal==='利润率';
  const diff=rate?(next.pr-prev.pr)*100:next.avgProf-prev.avgProf;
  if(!Number.isFinite(diff)) return result('no','利润率不可比');
  const change=Math.round(diff*100)/100;
  const text=(rate?'利润率 ':'日均净利 ')+(change>=0?'+':'')+change.toFixed(2)+(rate?'pp':' 元');
  if(goal==='放量增长' && !(next.avgAmt>prev.avgAmt && change>0) && (next.avgAmt>prev.avgAmt || change>0)) return result('watch','部分达到 · '+text);
  if(goal==='放量增长' && ![next.avgAmt,prev.avgAmt].every(Number.isFinite)) return result('no','成交数据不足');
  return result(change>0?'up':change<0?'down':'flat',text);
}

/* ---------- 抽屉内联动：该链接的投放调整 ---------- */
function adjChipHtml(r){
  const vd=verdict(r,effect(r));
  const d=String(r.time||"").slice(5,10);
  const it=H(r.item||r.plan||"调整");
  const ba=(r.before||r.after)?` <span class="arw">${H(r.before||"—")}→</span><b>${H(r.after||"—")}</b>`:"";
  const tip=[r.plan,r.item,(r.before||r.after)?`${r.before||"—"} → ${r.after||"—"}`:"",r.reason].filter(Boolean).join(" · ");
  return `<button class="adj-chip" data-adj-open="${H(r.linkId||"")}" title="${H(tip)}">`
    +`<b>${d}</b> ${it}${ba}<span class="jc ${vd.k}">${H(vd.t)}</span></button>`;
}
/* 某天是否改过 → 表格里给那天打标 */
window.adjDateMark=function(linkId,date,compact,row){
  const k=String(date||"").slice(0,10);
  if(!k||!linkId) return "";
  const rs=(row?recsOf(linkId).filter(r=>recordKey(r)===rowKey(row)):drawerRecords(linkId)).filter(r=>String(r.time||"").slice(0,10)===k);
  if(!rs.length) return "";
  const tip=rs.map(r=>{
    const it=r.item||r.plan||"调整";
    const ba=(r.before||r.after)?`${r.before||"—"} → ${r.after||"—"}`:"";
    return [it+"："+(ba||(r.reason||"")),ba&&r.reason?`（${r.reason}）`:""].join("");
  }).filter(Boolean).join("\n");
  return `<span class="dm${compact?" dm-i":""}" data-adj-open="${H(linkId)}" title="当天有投放调整：&#10;${H(tip)}">${compact?"✏️":"✏️ 改过"}</span>`;
};
/* 抽屉顶部的调整条 */
let dAdjLink="";
window.renderDAdj=function(linkId,title,shop,platform){
  const box=el("dAdj"); if(!box) return;
  const id=String(linkId||"").trim();
  dAdjLink=id;
  if(!id){ box.style.display="none"; box.innerHTML=""; return; }
  const rs=drawerRecords(id);
  box.style.display="block";
  const addBtn=`<button class="dadj-add" data-adj-new="${H(id)}" data-adj-title="${H(title||"")}" data-adj-shop="${H(shop||"")}" data-adj-platform="${H(platform||"")}">＋ 记一笔</button>`;
  if(!rs.length){
    box.innerHTML=`<div class="dadj-row"><span class="dadj-t">🎯 投放调整</span>`
      +`<span class="dadj-meta">还没有记录 · 记一笔后，这里会列出每次改动和前后效果</span>${addBtn}</div>`;
    return;
  }
  const last=rs[0];
  box.innerHTML=`<div class="dadj-row"><span class="dadj-t">🎯 投放调整</span>`
    +`<span class="dadj-meta">${rs.length} 次 · 最近 ${String(last.time||"").slice(5,10).replace("-","/")} · ${H(last.gstat||"进行中")}</span>`
    +`<span class="dadj-meta" style="color:var(--accent);cursor:pointer" data-adj-open="${H(id)}">查看完整时间线 →</span>`
    +`${addBtn}</div>`
    +`<div>${rs.slice(0,4).map(adjChipHtml).join("")}</div>`;
};

/* 点击抽屉里的调整条 / 记一笔 */
document.addEventListener("click",e=>{
  const th=e.target.closest("img.rc-thumb,img.pw-thumb");
  if(th){
    e.preventDefault(); e.stopPropagation();
    const lb=document.getElementById("lightbox");
    if(lb){ document.getElementById("lightboxImg").src=th.src; lb.style.display="flex"; }
    return;
  }
  const nw=e.target.closest("[data-adj-new]");
  if(nw){
    e.preventDefault(); e.stopPropagation();
    openForm({linkId:nw.dataset.adjNew,title:nw.dataset.adjTitle||"",shop:nw.dataset.adjShop||"",platform:nw.dataset.adjPlatform||""});
    return;
  }
  const op=e.target.closest("[data-adj-open]");
  if(op){
    e.preventDefault(); e.stopPropagation();
    const id=String(op.dataset.adjOpen||"");
    if(typeof V!=="undefined"&&V&&typeof vAdjId==="function"&&vAdjId()===id&&$("drawer").classList.contains("open")){
      V.view="records"; renderV();
    } else openRecPanel(id);
  }
},true);

/* ---------- 利润明细表：最近调整列 ---------- */
window.recCellHtml=function(r){
  const id=String(r["店铺款式编码"]||"").trim();
  const rs=recsOf(id).filter(rec=>recordKey(rec)===rowKey(r));
  const attr=`data-store="${H(r.店铺名称||'')}" data-rec-link="${H(id)}"`;
  if(!rs.length) return `<td class="reccell empty" ${attr}><span class="rc-plus">＋ 记一笔</span></td>`;
  const last=rs[0];
  const gap=dayDiff(String(last.time||"").slice(0,10),today());
  const g=last.gstat||"进行中";
  const what=last.item||last.plan||"调整";
  const ba=(last.before||last.after)?`${last.before||"—"}→${last.after||"—"}`:"";
  const ttl=[last.plan,last.item,(last.before||last.after)?`${last.before||"—"} → ${last.after||"—"}`:"",last.reason,`共 ${rs.length} 条记录`].filter(Boolean).join(" · ");
  return `<td class="reccell" ${attr} title="${H(ttl)}">`
    +`<span class="rdot ${g==="已完成"?"done":"watch"}"></span><b>${gap<=0?"今天":gap+"天前"}</b>`
    +`<span class="rc-what">${H(what.length>6?what.slice(0,6)+"…":what)}${ba?` <span class="rc-val">${H(ba)}</span>`:""}</span>`
    +(rs.length>1?`<span class="rc-cnt">${rs.length}</span>`:"")+`</td>`;
};
document.getElementById("tbody").addEventListener("click",e=>{
  const td=e.target.closest("td.reccell"); if(!td) return;
  e.stopPropagation();
  openRecPanel(td.dataset.recLink,{shops:[td.dataset.store]});
});

/* ================= 折线图：抽屉 / 记录面板共用 ================= */
const CHART_METS=[
  {k:"amt", label:"成交金额", f:fm, color:"var(--accent)"},
  {k:"prof",label:"净利润",   f:fm, color:"var(--green)"},
  {k:"gl",  label:"毛利额",   f:fm, color:"var(--amber)"},
  {k:"ad",  label:"推广费",   f:fm, color:"var(--red)"},
  {k:"roi", label:"平衡投产", f:fr, color:"#a78bfa", axis:2}
];
const CHART_MET_MAP={}; CHART_METS.forEach(m=>CHART_MET_MAP[m.k]=m);
function chartMets(){
  const saved=Array.isArray(prefs.chartM)?prefs.chartM.filter(k=>CHART_MET_MAP[k]):[];
  return saved.length?saved:["prof","ad"];
}
function setChartMets(arr){ prefs.chartM=arr; savePrefs(); }
/* 明细行 → 按日期聚合的日序列（严格升序） */
function dailySeries(rows){
  const m=new Map();
  for(const r of rows||[]){
    const d=String(r["日期"]||"").slice(0,10); if(!d) continue;
    let o=m.get(d); if(!o){ o={date:d,amt:0,prof:0,gl:0,ad:0}; m.set(d,o); }
    o.amt+=toNum(r[SALES_COL]); o.prof+=toNum(r["利润-经营利润"]);
    o.gl+=toNum(r["利润-毛利额"]); o.ad+=toNum(r["利润-其中：推广费"]);
  }
  const arr=[...m.values()].sort((x,y)=>x.date.localeCompare(y.date));
  for(const o of arr) o.roi=calcRoi(o.amt,o.ad,o.prof);
  return arr;
}
function metChipsHtml(sel){
  sel=sel||chartMets();
  return CHART_METS.map(m=>{
    const on=sel.includes(m.k);
    return `<span class="mchip${on?" on":""}" data-mk="${m.k}" style="${on?`color:${m.color}`:""}" title="${on?"点击隐藏":"点击显示"}"><i style="background:${m.color}"></i>${m.label}</span>`;
  }).join("");
}
function chartSvg(series,opt){
  opt=opt||{};
  /* opt.colors 只覆盖传入指标的线条/圆点颜色，不传就用 CHART_METS 里的默认色 */
  const mets=(opt.metrics||chartMets()).map(k=>CHART_MET_MAP[k]).filter(Boolean)
    .map(m=>(opt.colors&&opt.colors[m.k])?{...m,color:opt.colors[m.k]}:m);
  const marks=(opt.marks||[]).filter(Boolean);
  if(!series||series.length<2) return `<div class="chart-empty">折线图至少需要 2 天数据${series&&series.length===1?"（当前只有 1 天）":"（先导入利润表）"}</div>`;
  if(!mets.length) return `<div class="chart-empty">请至少选择一项指标</div>`;
  const H0=opt.h||260, W=opt.w||880, L=58, R=mets.some(m=>m.axis===2)?58:18, T=16, B=30;
  const lm=mets.filter(m=>m.axis!==2), rm=mets.filter(m=>m.axis===2);
  const rng=vals=>{
    if(!vals.length) return [0,1];
    const rawMin=Math.min(...vals), rawMax=Math.max(...vals);
    let a=rawMin, b=rawMax;
    if(a>0&&a<b*0.55) a=0;
    if(b<0&&b>a*0.55) b=0;
    if(a===b) b=a+Math.abs(a||1)*0.1+1;
    const pad=(b-a)*0.08;
    let lo=a-pad, hi=b+pad;
    if(rawMin>=0&&lo<0) lo=0;          /* 数据全为正时不要跌破 0 */
    if(rawMax<=0&&hi>0) hi=0;
    return [lo,hi];
  };
  const lv=[],rv=[];
  for(const m of lm) for(const p of series){ const v=p[m.k]; if(typeof v==="number"&&!isNaN(v)) lv.push(v); }
  for(const m of rm) for(const p of series){ const v=p[m.k]; if(typeof v==="number"&&!isNaN(v)) rv.push(v); }
  const L1=rng(lv), R1=rng(rv);
  const x=i=>L+(W-L-R)*(series.length<=1?0:i/(series.length-1));
  const yL=v=>T+(H0-T-B)*(1-(v-L1[0])/((L1[1]-L1[0])||1));
  const yR=v=>T+(H0-T-B)*(1-(v-R1[0])/((R1[1]-R1[0])||1));
  const ax=v=>Math.abs(v)>=10000?(v/10000).toFixed(1)+"万":Math.abs(v)>=1000?(v/1000).toFixed(1)+"k":String(Math.round(v));
  let g="";
  for(let i=0;i<=4;i++){
    const yy=T+(H0-T-B)*i/4;
    g+=`<line x1="${L}" y1="${yy.toFixed(1)}" x2="${W-R}" y2="${yy.toFixed(1)}" style="stroke:var(--td-border)" stroke-width=".7"/>`;
    if(lm.length) g+=`<text x="${L-8}" y="${(yy+3.5).toFixed(1)}" text-anchor="end" font-size="9.5" style="fill:var(--text3)">${ax(L1[1]-(L1[1]-L1[0])*i/4)}</text>`;
    if(rm.length) g+=`<text x="${W-R+8}" y="${(yy+3.5).toFixed(1)}" font-size="9.5" style="fill:var(--text3)">${(R1[1]-(R1[1]-R1[0])*i/4).toFixed(2)}</text>`;
  }
  const n=series.length, step=Math.max(1,Math.ceil((n-1)/6));
  let xl="";
  for(let i=0;i<n;i+=step) xl+=`<text x="${x(i).toFixed(1)}" y="${H0-9}" text-anchor="middle" font-size="9.5" style="fill:var(--text3)">${H(series[i].date.slice(5))}</text>`;
  if((n-1)%step!==0) xl+=`<text x="${x(n-1).toFixed(1)}" y="${H0-9}" text-anchor="middle" font-size="9.5" style="fill:var(--text3)">${H(series[n-1].date.slice(5))}</text>`;
  const dmap=new Map(); series.forEach((p,i)=>dmap.set(p.date,i));
  let mk=""; const seen=new Set();
  for(const m of marks){
    const d=String(m.date||"").slice(0,10), i=dmap.get(d);
    if(i==null||seen.has(d)) continue; seen.add(d);
    const xx=+x(i).toFixed(1);
    mk+=`<line x1="${xx}" y1="${T}" x2="${xx}" y2="${H0-B}" style="stroke:var(--amber)" stroke-width="1" stroke-dasharray="3 3" opacity=".65" pointer-events="none"/>`
      +`<circle cx="${xx}" cy="${T-4}" r="2.4" style="fill:var(--amber)" pointer-events="none"/>`
      +`<rect class="ch-adj-hit" x="${xx-7}" y="${T}" width="14" height="${H0-B-T}" fill="transparent" data-adj-date="${H(d)}" style="cursor:pointer"/>`;
  }
  let lines="",dots="";
  for(const m of mets){
    const yf=m.axis===2?yR:yL;
    let connected=false, path="";
    series.forEach((p,i)=>{
      if(!Number.isFinite(p[m.k])){ connected=false; return; }
      path+=(connected?"L":"M")+x(i).toFixed(1)+","+yf(p[m.k]).toFixed(1); connected=true;
    });
    const dash=m.k==="ad"?' stroke-dasharray="4 3" opacity=".9"':"";
    lines+=`<path d="${path}" fill="none" style="stroke:${m.color}" stroke-width="${m.k==="prof"?1.9:1.5}"${dash} pointer-events="none"/>`;
  }
  if(n<=48){
    for(const m of mets){
      const yf=m.axis===2?yR:yL;
      series.forEach((p,i)=>{
        if(!Number.isFinite(p[m.k])) return;
        dots+=`<circle cx="${x(i).toFixed(1)}" cy="${yf(p[m.k]).toFixed(1)}" r="2.2" style="fill:${m.color}" pointer-events="none"/>`;
      });
    }
  }
  /* 悬停要用：绘图区上下边界、指标顺序与颜色、每个点的 x 与各指标 y */
  const ptArr=series.map((p,i)=>[+x(i).toFixed(1),...mets.map(m=>+((m.axis===2?yR:yL)(p[m.k])).toFixed(1))]);
  return `<svg viewBox="0 0 ${W} ${H0}" role="img" data-geo="${T},${H0-B}" data-mets="${mets.map(m=>m.k).join(",")}" data-colors="${mets.map(m=>m.color).join(",")}" data-pts='${JSON.stringify(ptArr)}'>${g}${xl}${mk}${lines}${dots}</svg>`;
}

/* ================= 图表悬停：十字线 + 浮动面板（v3.7.0） ================= */
const CH_WEEK="日一二三四五六";
/* 图上没画、但在面板里补充显示的指标，顺序固定 */
const CH_SUPP=[
  ["amt","成交金额",v=>fmtMoney(v)],
  ["ad","推广费用",v=>fmtMoney(v)],
  ["prof","净利润",v=>fmtMoney(v)],
  ["pr","利润率",v=>isNaN(v)?"—":v.toFixed(1)+"%"],
  ["roi","平衡投产",v=>isNaN(v)?"—":v.toFixed(2)]
];
function attachChartHover(host, series, marks){
  if(!host||!series||series.length<2) return;
  const svg=host.querySelector("svg"); if(!svg) return;
  let pts; try{ pts=JSON.parse(svg.dataset.pts||"[]"); }catch(e){ return; }
  if(!pts.length) return;
  const mets=(svg.dataset.mets||"").split(",").filter(Boolean);
  const colors=(svg.dataset.colors||"").split(",");
  const geo=(svg.dataset.geo||"16,230").split(",").map(Number);
  const T=geo[0]||0, B=geo[1]||0;
  const NS="http://www.w3.org/2000/svg";

  const cross=document.createElementNS(NS,"g");
  cross.setAttribute("pointer-events","none");
  cross.style.display="none";
  const line=document.createElementNS(NS,"line");
  line.setAttribute("y1",T); line.setAttribute("y2",B);
  line.style.stroke="var(--text3)"; line.style.strokeWidth="1"; line.style.strokeDasharray="3 3";
  cross.appendChild(line);
  const dotEls=mets.map((k,j)=>{
    const c=document.createElementNS(NS,"circle");
    c.setAttribute("r","3.5"); c.setAttribute("stroke-width","2");
    c.style.fill=colors[j]||"var(--accent)"; c.style.stroke="var(--panel)";
    cross.appendChild(c); return c;
  });
  svg.appendChild(cross);

  let tip=host.querySelector(".ch-tip");
  if(!tip){ tip=document.createElement("div"); tip.className="ch-tip"; host.appendChild(tip); }
  tip.style.display="none";

  const markMap=new Map();
  for(const m of marks||[]){
    const d=String(m.date||"").slice(0,10); if(!d) continue;
    if(!markMap.has(d)) markMap.set(d,[]);
    markMap.get(d).push(m);
  }

  host.onmousemove=e=>{
    const r=svg.getBoundingClientRect(); if(!r.width) return;
    const vbW=svg.viewBox.baseVal.width||r.width;
    const mx=(e.clientX-r.left)/r.width*vbW;
    let bi=0, bd=Infinity;
    for(let i=0;i<pts.length;i++){ const dd=Math.abs(pts[i][0]-mx); if(dd<bd){ bd=dd; bi=i; } }
    const px=pts[bi][0], p=series[bi]||{};
    cross.style.display="";
    line.setAttribute("x1",px); line.setAttribute("x2",px);
    dotEls.forEach((c,j)=>{ const y=pts[bi][j+1]; c.style.display=y==null?"none":""; if(y!=null){c.setAttribute("cx",px); c.setAttribute("cy",y);} });

    const dt=new Date(String(p.date||"")+"T00:00:00");
    const wd=isNaN(dt.getTime())?"":" 周"+CH_WEEK[dt.getDay()];
    let h=`<div class="hd">${H(String(p.date||"").slice(5))}${wd}</div>`;
    mets.forEach((m,j)=>{
      const meta=CHART_MET_MAP[m]; if(!meta) return;
      h+=`<div class="r"><span><i class="dot" style="background:${colors[j]||meta.color}"></i>${meta.label}</span><b>${meta.f(p[m])}</b></div>`;
    });
    const pr=p.amt?p.prof/p.amt*100:NaN;
    const vals={amt:p.amt,ad:p.ad,prof:p.prof,pr:pr,roi:p.roi};
    const extra=CH_SUPP.filter(([k])=>!mets.includes(k)&&vals[k]!==undefined&&!isNaN(vals[k]));
    if(extra.length){
      h+="<hr>";
      for(const [k,label,f] of extra) h+=`<div class="r"><span>${label}</span><b>${f(vals[k])}</b></div>`;
    }
    const dayMarks=markMap.get(String(p.date||""))||[];
    if(dayMarks.length){
      h+=`<hr><div class="r adj"><span>调整 ${dayMarks.length} 条</span></div>`;
      dayMarks.slice(0,3).forEach(m=>{
        const t=String(m.label||"调整");
        h+=`<div class="r adjtxt"><span>${H(t.length>24?t.slice(0,23)+"…":t)}</span></div>`;
      });
      if(dayMarks.length>3) h+=`<div class="r hint"><span>还有 ${dayMarks.length-3} 条</span></div>`;
      h+=`<div class="r hint"><span>点击图上的琥珀标记查看</span></div>`;
    }
    tip.innerHTML=h;
    tip.style.display="block";
    const hr=host.getBoundingClientRect();
    const mouseX=e.clientX-hr.left, mouseY=e.clientY-hr.top;
    const tw=tip.offsetWidth, th=tip.offsetHeight;
    let x=mouseX+12;
    if(x+tw>hr.width-4) x=mouseX-12-tw;
    if(x<4) x=4;
    let y=mouseY-th-12;
    if(y<4) y=mouseY+12;
    if(y+th>hr.height-4) y=Math.max(4,hr.height-4-th);
    tip.style.left=x+"px"; tip.style.top=y+"px";
  };
  host.onmouseleave=()=>{
    cross.style.display="none";
    tip.style.display="none";
  };
  /* C2：只有透明矩形响应点击，点完跳到台账对应链接 */
  svg.addEventListener("click",e=>{
    const hit=e.target&&e.target.closest?e.target.closest(".ch-adj-hit"):null;
    if(!hit) return;
    e.stopPropagation();
    const day=hit.dataset.adjDate;
    const arr=markMap.get(day)||[];
    jumpToAdj(day, arr[0]?arr[0].linkId:"");
  });
}

/* ---------- 卡片 ---------- */
function mc(label,a,b,f,pp){  let d;
  if(pp){ d=(isNaN(a)||isNaN(b))?null:(b-a)*100; }
  else { d=(isNaN(a)||isNaN(b)||!a)?null:(b-a)/Math.abs(a)*100; }
  const cls=d==null?"":d>0.5?"up":d<-0.5?"down":"";
  const dt=d==null?"—":`${d>0?"+":""}${d.toFixed(pp?1:0)}${pp?"pp":"%"}`;
  return `<div class="mc"><div class="mcl">${label}</div><div class="mcv">${f(a)} → <b>${f(b)}</b></div><div class="mcd ${cls}">${dt}</div></div>`;
}
function metricsHtml(m){
  if(!m) return `<div class="rphint" style="padding:10px">${ROWS.length?"该链接在利润表中暂无数据":"未导入利润表，导入后自动出现前后对比"}</div>`;
  if(!m.ok) return `<div class="rphint" style="padding:10px">前后净利润数据不足。调整日单列，从次日开始观察。</div>`;
  return `<small>调整日单列，从次日观察 · 前 ${m.prev.days} 天 / 后 ${m.next.days} 天有记录</small><div class="rc-metrics">
    ${mc("日均成交",m.prev.avgAmt,m.next.avgAmt,fm)}
    ${mc("日均净利润",m.prev.avgProf,m.next.avgProf,fm)}
    ${mc("日均推广费",m.prev.avgAd,m.next.avgAd,fm)}
    ${mc("平均利润率",m.prev.pr,m.next.pr,fPr,true)}
  </div>`;
}
function cardHtml(r){
  const m=effect(r), v=verdict(r,m);
  const t=String(r.time||"").replace("T"," ").slice(0,16);
  const link=r.linkId?`<span class="rc-id">ID ${H(r.linkId)}</span><span class="cpy" data-cpy="${H(r.linkId)}" title="复制链接ID">⧉</span>`:"";
  const head=r.title||r.product||"（未填标题）";
  const chg=(r.before||r.after)
    ? `<div class="rc-chg"><span class="rc-field">${H(r.item||"调整")}</span>${r.before?`<span class="rc-before">${H(r.before)}</span>`:""}${r.before&&r.after?`<span class="rc-arrow">→</span>`:""}${r.after?`<span class="rc-after">${H(r.after)}</span>`:""}</div>`
    : `<div class="rc-chg"><span class="rc-field">${H(r.item||"调整")}</span><span class="rc-after">${H(r.plan||"")}</span></div>`;
  const img=imgOf(r.linkId,storeScope(r)[0]);
  const thumb=img?`<img class="rc-thumb" src="${H(img)}" loading="lazy" alt="" data-img="${H(img)}" data-imgfail="hide">`:"";
  return `<div class="rcard" data-rid="${H(r.id)}">
    ${thumb}
    <div class="rc-body">
    <div class="rc-top">
      <span class="rc-time">${H(t)}</span>
      <span class="pbadge">${H(r.platform||"—")}</span>
      <span class="vbadge ${v.cls}">${H(v.t)}</span>
      <span class="sbadge" data-act="toggle" title="点击切换进行中/已完成">${H(r.gstat||"进行中")}</span>
      ${r.planId?`<span class="planbadge" title="由调整计划确认后生成，时间是确认那一刻">计划转入</span>`:""}
      <span class="rc-time" style="margin-left:auto">${H(shopLabel(r))}</span>
    </div>
    <div class="rc-title">${H(head)} ${link}</div>
    ${chg}
    ${r.reason?`<div class="rc-reason">${H(r.reason)}</div>`:""}
    ${metricsHtml(m)}
    <div class="rc-actions">
      <button class="btn ghost" data-act="edit">编辑</button>
      <button class="btn ghost" data-act="trend">看趋势</button>
      <button class="btn ghost" data-act="del">删除</button>
      ${r.next?`<span class="rc-time" style="margin-left:auto;font-size:11px;color:var(--text3)">后续：${H(r.next.length>36?r.next.slice(0,36)+"…":r.next)}</span>`:""}
    </div>
    </div>
  </div>`;
}
document.addEventListener("click",ledgerHandler(async e=>{
  const b=e.target.closest("[data-act]"); if(!b) return;
  const card=b.closest("[data-rid]"); if(!card) return;
  const r=recList.find(x=>String(x.id)===card.dataset.rid); if(!r) return;
  const act=b.dataset.act;
  if(act==="edit"){ openForm(r); }
  else if(act==="del"){
    const label=[String(r.time||"").slice(0,10), r.title||r.product||"", r.item||""].filter(Boolean).join(" · ");
    await loadLedger(s=>editLedgerRow(s.records,r,null));
    toast(`已删除：${label}`, {kind:"warn", action:{label:"撤销", fn:ledgerHandler(async()=>{
      await loadLedger(s=>importLedger(s,[r],[])); toast("已恢复这条记录",{kind:"ok"});
    })}});
  }
  else if(act==="toggle"){
    const gstat=(r.gstat||"进行中")==="进行中"?"已完成":"进行中";
    await loadLedger(s=>editLedgerRow(s.records,r,{gstat})); toast("状态："+gstat);
  }
  else if(act==="trend"){ openRecPanel(r.linkId,{shops:storeScope(r)}); }
}));

/* ---------- 台账：以「链接」为主体（一个链接一块，块内是该链接的调整流水） ---------- */
function ledgerGroups(){
  const list=ledgerList();
  const map=new Map();
  for(const r of list){
    const k=recordKey(r)||("_"+String(r.id||""));
    let g=map.get(k);
    if(!g){ g={key:k,linkId:String(r.linkId||""),recs:[]}; map.set(k,g); }
    g.recs.push(r);
  }
  const gs=[...map.values()];
  for(const g of gs) g.recs.sort((a,b)=>String(b.time||"").localeCompare(String(a.time||"")));
  gs.sort((a,b)=>String(b.recs[0].time||"").localeCompare(String(a.recs[0].time||"")));
  const visible=lgStatus?gs.filter(g=>(g.recs[0].gstat||"进行中")===lgStatus):gs;
  return {gs:visible,list:visible.flatMap(g=>g.recs)};
}
function pwCardHtml(g){
  const rs=g.recs, last=rs[0];
  const id=String(g.linkId||"");
  const selected=id&&lgSelected.has(g.key);
  const img=id?imgOf(id,storeScope(last)[0]):"";
  const name=last.title||last.product||"（未填标题）";
  const gap=dayDiff(String(last.time||"").slice(0,10),today());
  const when=gap<=0?"今天":gap===1?"昨天":gap+"天前";
  const m=effect(last), v=verdict(last,m);
  const done=(last.gstat||"进行中")==="已完成";
  const media=img
    ?`<img class="pw-thumb" src="${H(img)}" loading="lazy" alt="" data-img="${H(img)}" data-imgfail="pw">`
    :`<div class="pw-ph">无图</div>`;
  const ba=(last.before||last.after)
    ?`<span class="pw-t">${H(last.item||"调整")}</span><span class="pw-b">${H(last.before||"—")}</span><span class="pw-arw">→</span><span class="pw-a">${H(last.after||"—")}</span>`
    :`<span class="pw-t">${H(last.plan||"调整")}</span>`;
  /* pp=true 时变化量按百分点显示（利润率口径），否则按相对百分比（金额口径） */
  const kv=(label,a,b,f,pp)=>{
    if(a==null||b==null||isNaN(a)||isNaN(b)) return "";
    let d,unit,dec;
    if(pp){ d=(b-a)*100; unit="pp"; dec=1; }
    else { d=Math.abs(a)>1e-9?(b-a)/Math.abs(a)*100:0; unit="%"; dec=0; }
    const cls=d>0.05?"up":d<-0.05?"down":"";
    return `<div class="pw-kv"><span class="k">${label}</span><span class="v">${f(a)}<span class="arw">→</span>${f(b)}</span><span class="d ${cls}">${(d>=0?"+":"")+d.toFixed(dec)+unit}</span></div>`;
  };
  const kvs=(m&&m.ok)?kv("净利润",m.prev.avgProf,m.next.avgProf,fm)+kv("利润率",m.prev.pr,m.next.pr,fPr,true):"";
  return `<div class="pw-card${selected?" is-selected":""}" data-store-list="${H(JSON.stringify(storeScope(last)))}" data-open-link="${H(id)}" data-lk="${H(g.key)}" title="点击查看趋势图与全部调整记录">
    <div class="pw-media">${media}${id?`<label class="pw-select" title="选择该商品及其全部历史调整记录"><input type="checkbox" data-lg-select="${H(g.key)}" aria-label="选择商品 ${H(name)}"${selected?" checked":""}><span>选择</span></label>`:""}${rs.length>1?`<span class="pw-cnt" title="该链接共有 ${rs.length} 次调整">${rs.length} 次</span>`:""}<span class="pw-hint">点击看趋势与全部记录</span></div>
    <div class="pw-body">
      <div class="pw-name">${H(name)}</div>
      <div class="pw-id">ID ${H(id||"—")}${id?`<span class="cpy" data-cpy="${H(id)}" title="复制链接ID">⧉</span>`:""}</div>
      <div class="pw-shop">${H(shopLabel(last))}</div>
      ${kvs?`<div class="pw-kvs">${kvs}</div>`:""}
      <div class="pw-last"><span class="pw-dot${done?" done":""}" title="${done?"已完成":"进行中"}"></span><span class="pw-date">${H(String(last.time||"").slice(5,10).replace("-","/"))}</span>${ba}</div>
      <div class="pw-foot"><span class="vbadge ${v.cls}" title="${H(v.t)}">${H(v.k==="no"?"无数据":v.t)}</span><span class="pw-when">${H(when)}</span></div>
    </div>
  </div>`;
}
/* C2：从图表上的调整标记跳到台账里对应的链接（按 id 定位，不用文字匹配） */
function jumpToAdj(date, linkId){
  const d=String(date||"").slice(0,10);
  const key=norm(linkId);
  const dayList=(linkId?drawerRecords(linkId):recList).filter(r=>String(r.time||"").slice(0,10)===d);
  const hit=key?dayList.filter(r=>norm(r.linkId)===key):dayList;
  if(!hit.length){ toast("这条调整记录已不存在",{kind:"warn"}); return; }
  try{ closeDrawer(); }catch(e){}
  switchView("ledger");
  /* 台账默认只看近30天，不放开时段就可能看不到目标记录 */
  lgRange="all"; lgShops=new Set(); lgVerdict=""; lgStatus=""; lgKw="";
  const rg=el("lgRange"); if(rg) rg.querySelectorAll(".vtab").forEach(x=>selectGroupButton(x,x.dataset.r==="all"));
  const vd=el("lgVerdict"), st=el("lgStatus"), se=el("lgSearch");
  if(vd) vd.value=""; if(st) st.value=""; if(se) se.value="";
  paintLgShopBtn(); paintLgFilters(); renderLedger();
  const lk=recordKey(hit[0]);
  const card=[...el("lgList").querySelectorAll("[data-lk]")].find(c=>c.dataset.lk===lk);
  if(card){
    card.scrollIntoView({block:"center",behavior:"smooth"});
    card.classList.remove("flash");
    void card.offsetWidth;
    card.classList.add("flash");
    setTimeout(()=>card.classList.remove("flash"),2000);
  }
  toast(`已定位到 ${hit.length} 条调整记录`);
}

/* 点卡片打开该链接的趋势面板（图片区走灯箱放大） */
document.addEventListener("click",e=>{
  if(e.target.closest(".pw-select")) return;
  if(e.target.closest(".cpy")) return;
  if(e.target.closest(".pw-media img")) return;   /* 图片交给灯箱放大 */
  const op=e.target.closest("[data-open-link]");
  if(!op) return;
  e.preventDefault(); e.stopPropagation();
  if(op.dataset.openLink) openRecPanel(op.dataset.openLink,{shops:JSON.parse(op.dataset.storeList||"[]")});
},true);

/* ---------- 窗口胶囊 ---------- */
function paintWinChips(){
  const html=WINS.map(([v,l])=>`<span class="wchip${winDays===v?" on":""}" data-win="${v}">${l}</span>`).join("");
  if(el("lgWin")) el("lgWin").innerHTML=html;
}
document.addEventListener("click",e=>{
  const c=e.target.closest(".wchip[data-win]"); if(!c) return;
  winDays=+c.dataset.win; prefs.win=winDays; savePrefs(); paintWinChips();
  if(viewMode==="ledger") renderLedger();
  if(typeof V!=="undefined"&&V) renderV();
});

/* ---------- 台账 ---------- */
let lgRange="30", lgShops=new Set(), lgVerdict="", lgStatus="", lgKw="";
function ledgerList(){
  let from="";
  if(lgRange==="30") from=shiftDate(today(),-29);
  if(lgRange==="7") from=shiftDate(today(),-6);
  const kw=lgKw.trim().toLowerCase();
  let list=recList.filter(r=>{
    const d=String(r.time||"").slice(0,10);
    if(from&&d<from) return false;
    if(lgShops.size&&!lgShops.has(r.shop||"")) return false;
    if(kw){
      const hay=[r.linkId,r.title,r.product,r.item,r.before,r.after,r.reason,r.next,r.shop,r.plan,r.goal].join(" ").toLowerCase();
      if(hay.indexOf(kw)<0) return false;
    }
    return true;
  });
  if(lgVerdict) list=list.filter(r=>verdict(r,effect(r)).k===lgVerdict);
  return list.sort((a,b)=>String(b.time||"").localeCompare(String(a.time||"")));
}
function renderLedger(){
  const groups=ledgerGroups();
  const list=groups.list;
  let up=0,down=0,flat=0,watch=0,no=0;
  for(const r of list){ const k=verdict(r,effect(r)).k; if(k==="up")up++; else if(k==="down")down++; else if(k==="flat")flat++; else if(k==="watch")watch++; else no++; }
  const links=new Set(list.map(recordKey).filter(Boolean)).size;
  const f=(label,text,cls)=>`<div class="stat"><div class="label">${label}</div><div class="val ${cls||""}">${text}</div></div>`;
  el("lgStats").innerHTML=
    f("调整次数",list.length.toLocaleString())+
    f("涉及链接",links.toLocaleString())+
    f("◆ 有效",up,"pos")+f("◆ 无效",down,"neg")+
    f("持平",flat)+f("观察中",watch)+
    (no?f("无数据",no):"")+
    `<div class="stat"><div class="label">对比窗口</div><div class="val" style="font-size:13px">${winDays>0?`前后各 ${winDays} 天`:"全部历史"}</div></div>`;
  const note=ROWS.length?"":`<div class="rphint" style="margin:0 0 12px">当前未导入利润表：记录可正常查看与编辑，导入后自动补齐「有效 / 无效」判定与前后对比。</div>`;
  el("lgList").innerHTML=note+(groups.gs.length
    ? `<div class="pw">${groups.gs.map(pwCardHtml).join("")}</div>`
    : `<div class="rphint">${recList.length?"当前筛选条件下没有记录":"还没有任何调整记录 —— 点右上角「✏️ 记一笔」开始，或在利润明细表的「调整记录」列点「＋ 记一笔」。"}</div>`);
  el("ledgerCnt").textContent=recList.length;
  paintLgShopBtn();
  paintLgBulkBar(groups.gs);
}
function paintLgBulkBar(visibleGroups){
  const existing=new Set(recList.map(r=>recordKey(r)).filter(Boolean));
  for(const key of lgSelected){ if(!existing.has(key)) lgSelected.delete(key); }
  const visible=new Set((visibleGroups||[]).map(g=>g.key).filter(Boolean));
  const recordCount=recList.filter(r=>lgSelected.has(recordKey(r))).length;
  const allVisible=visible.size>0&&[...visible].every(key=>lgSelected.has(key));
  el("lgBulkCount").textContent=lgSelected.size
    ?`已选 ${lgSelected.size} 个商品，共 ${recordCount} 条历史记录`
    :"未选择商品";
  el("lgSelectVisible").disabled=!visible.size;
  el("lgSelectVisible").textContent=allVisible?"取消全选当前结果":"全选当前结果";
  el("lgClearSelected").disabled=!lgSelected.size;
  el("lgDeleteSelected").disabled=!lgSelected.size;
}

/* ---------- 新增 / 编辑表单 ---------- */
let editingId=null;
let formOriginal=null;
let formMode="rec";        // rec=记一笔；plan=调整计划（复用同一张表单，只是不填时间）
let planEditingId=null;
let reviewPlanId=null;
let reviewForm=false, newPlanExtra=null;
let rmTipTimer=null;
function hint(msg,warn){
  const n=el("rmHint"); n.textContent=msg||""; n.className="mhint"+(warn?" warn":"");
  clearTimeout(rmTipTimer); if(msg) rmTipTimer=setTimeout(()=>{ n.textContent=""; },4000);
}
function nowLocal(){ return new Date(Date.now()+8*3600000).toISOString().slice(0,16); }
function fillPlans(selected){
  const p=el("rmPlatform").value;
  el("rmPlan").innerHTML=(reviewForm?'<option value="">请选择（可选）</option>':"")+(PLANS[p]||["其他"]).map(x=>`<option${x===selected?" selected":""}>${x}</option>`).join("");
}
function fillShopList(){
  const set=new Set();
  (shops[el("rmPlatform").value]||[]).forEach(s=>set.add(s));
  recList.forEach(r=>{ if(r.shop) set.add(r.shop); });
  ROWS.forEach(r=>{ const s=splitShop(r["店铺名称"]||"").shop; if(s) set.add(s); });
  el("rmShopList").innerHTML=[...set].map(s=>`<option value="${H(s)}">`).join("");
}
/* 从链接ID反查平台/店铺/标题：记录侧优先，其次利润表（店铺列格式「平台-店铺」） */
function autoFillFromLink(linkId){
  const id=String(linkId||"").trim();
  if(!id) return {};
  if(products()?.byCode.get(norm(id))?.size>1) return {};
  const rec=recsOf(id)[0];
  const pr=ROWS.find(x=>norm(x["店铺款式编码"])===norm(id));
  const sp=splitShop((rec&&rec.shop)||(pr&&pr["店铺名称"])||"");
  return {
    platform:(rec&&rec.platform)||sp.platform||"",
    shop:sp.shop||(rec&&rec.shop)||(pr&&pr["店铺名称"])||"",
    title:(rec&&rec.title)||(pr&&pr["商品名称"])||""
  };
}
/* ---------- 记一笔：精简链接信息与自定义快捷项 ---------- */
const RM_QUICK_FIELDS={item:{id:"rmItem",label:"调整项"},reason:{id:"rmReason",label:"为什么改"},next:{id:"rmNext",label:"后续计划"}};
const RM_QUICK_DEFAULTS={item:["日限额","投产目标","计划类型"],reason:["利润率下降","推广费占比偏高","放量测试"],next:["观察3天后复盘","观察7天后复盘","维持当前设置继续观察"]};
function rmCleanQuickValues(values){
  return [...new Set((Array.isArray(values)?values:[]).filter(v=>typeof v==="string").map(v=>v.trim()).filter(v=>v&&v.length<=500))];
}
function rmReadQuickOptions(saved){
  const out={};
  for(const key of Object.keys(RM_QUICK_FIELDS)) out[key]=rmCleanQuickValues(saved&&Array.isArray(saved[key])?saved[key]:RM_QUICK_DEFAULTS[key]);
  return out;
}
let rmQuickOptions=rmReadQuickOptions(prefs.recordQuickOptions);
let rmQuickUI={};
let rmReturnFocus=null;
let rmAutoIdentity={title:"",shop:""};
let rmIdentityTimer=null,rmMatchedLinkId="";
async function rmPersistQuickOptions(next){
  const clean=rmReadQuickOptions(next);
  try{ ST.set(PREF_KEY,JSON.stringify(Object.assign({},prefs,{recordQuickOptions:clean}))); await window.ST?.flush(); }
  catch(e){ return false; }
  prefs.recordQuickOptions=clean;
  rmQuickOptions=clean;
  return true;
}
function rmMergeQuickOptions(saved){
  if(!saved||typeof saved!=="object") return true;
  const merged={};
  for(const key of Object.keys(RM_QUICK_FIELDS)) merged[key]=rmCleanQuickValues(rmQuickOptions[key].concat(Array.isArray(saved[key])?saved[key]:[]));
  return rmPersistQuickOptions(merged);
}
function rmQuickState(key){
  return rmQuickUI[key]||(rmQuickUI[key]={managing:false,editor:false,editIndex:-1,draft:"",error:""});
}
function rmRenderQuick(key){
  const cfg=RM_QUICK_FIELDS[key], root=el("recModal").querySelector(`[data-rm-quick="${key}"]`);
  if(!cfg||!root) return;
  const ui=rmQuickState(key), value=el(cfg.id).value.trim();
  const selected=text=>key==="item"?value===text:value===text||value.split(/\r?\n/).some(line=>line.trim()===text);
  const chips=rmQuickOptions[key].map((text,i)=>`<span class="rm-quick-chip${selected(text)?" is-used":""}"><button type="button" data-rmq-action="apply" data-rmq-index="${i}" title="${H(text)}">${H(text)}</button>${ui.managing?`<button type="button" data-rmq-action="edit" data-rmq-index="${i}" aria-label="编辑快捷项：${H(text)}">编辑</button><button type="button" data-rmq-action="remove" data-rmq-index="${i}" aria-label="删除快捷项：${H(text)}">删除</button>`:""}</span>`).join("");
  root.innerHTML=`<div class="rm-quick-bar"><span class="rm-quick-help">${key==="item"?"点击快捷项填入":"点击快捷项追加，保留已输入内容"}</span><button type="button" class="rm-quick-link" data-rmq-action="add">＋ 添加</button><button type="button" class="rm-quick-link" data-rmq-action="manage" aria-pressed="${ui.managing}">${ui.managing?"完成管理":"管理"}</button></div>`
    +`<div class="rm-quick-list">${chips||'<span class="rm-quick-empty">暂无快捷项，可添加常用内容</span>'}</div>`
    +(ui.editor?`<div class="rm-quick-editor"><label for="rmQuickDraft-${key}">${ui.editIndex<0?"添加":"编辑"}${H(cfg.label)}快捷项</label>${key==="item"?`<input type="text" id="rmQuickDraft-item" data-rmq-draft="item" maxlength="500" value="${H(ui.draft)}" placeholder="输入单行调整项">`:`<textarea id="rmQuickDraft-${key}" data-rmq-draft="${key}" rows="2" maxlength="500" placeholder="输入常用内容">${H(ui.draft)}</textarea>`}<div class="rm-quick-editor-actions"><span class="rm-quick-note">仅保存为快捷项，不会提交调整记录</span><button type="button" class="btn" data-rmq-action="cancel">取消</button><button type="button" class="btn primary" data-rmq-action="save">保存快捷项</button></div></div>`:"")
    +(ui.error?`<div class="rm-quick-error" role="status">${H(ui.error)}</div>`:"");
}
function rmUpdateIdentitySummary(){
  const id=el("rmLinkId").value.trim(), title=el("rmTitleIn").value.trim();
  el("rmIdentityTitle").textContent=title||(id?"链接 "+id:"选择要记录的链接");
  el("rmIdentityTitle").title=title||id;
  el("rmIdentityMeta").textContent=id?[el("rmPlatform").value,el("rmShop").value.trim(),"ID "+id].filter(Boolean).join(" · "):"填写链接 ID 后可自动匹配商品与店铺";
}
function rmFocusIdentity(id){
  el("rmIdentity").open=true;
  const target=el(id); target.focus(); target.scrollIntoView({block:"nearest"});
}
function openForm(pre,mode){
  pre=pre||{};
  formOriginal=pre.id?{...pre}:null;
  formMode=mode==="plan"?"plan":"rec";
  reviewPlanId=null;
  rmReturnFocus=document.activeElement;
  editingId=formMode==="rec"?(pre.id||null):null;
  planEditingId=formMode==="plan"?(pre.id||null):null;
  reviewForm=pre.reviewTask===true;
  newPlanExtra=formMode==="plan"&&!planEditingId&&reviewForm?{src:"ai",reviewTask:true,reviewBaseline:pre.reviewBaseline}:null;
  rmQuickUI={};
  clearTimeout(rmIdentityTimer);
  delete el("rmPlatform").dataset.touched;
  el("rmHead").textContent=formMode==="plan"
    ?(planEditingId?"编辑调整计划":"新增调整计划")
    :(editingId?"编辑调整记录":"新增调整记录");
  el("rmSave").textContent=formMode==="plan"?"保存计划":"保存记录";
  /* 「加入清单」只在记一笔的新建场景出现：编辑已有记录时它是既成事实，不能退回待办 */
  el("rmToList").style.display=(formMode==="rec"&&!editingId)?"":"none";
  el("rmTimeFld").style.display=formMode==="plan"?"none":"";
  el("rmPlanFld").classList.toggle("full",formMode==="plan");
  const linkId=String(pre.linkId||"").trim();
  el("rmLinkId").readOnly=reviewForm&&!!linkId;
  rmMatchedLinkId=linkId;
  const auto=(linkId&&(!pre.shop||!pre.platform||!pre.title))?autoFillFromLink(linkId):{};
  const sp=splitShop(pre.shop||auto.shop||"");
  const platform=pre.platform||auto.platform||sp.platform||(reviewForm?"":"PDD");
  el("rmPlatform").innerHTML=[...new Set(Object.keys(PLANS).concat(platform))].map(p=>`<option value="${H(p)}">${H(p||"请选择平台")}</option>`).join("");
  el("rmPlatform").value=platform;
  fillPlans(pre.plan);
  if(pre.plan&&![...el("rmPlan").options].some(o=>o.value===pre.plan)) el("rmPlan").add(new Option(pre.plan,pre.plan));
  if(pre.plan) el("rmPlan").value=pre.plan;
  fillShopList();
  el("rmTime").value=String(pre.time||nowLocal()).slice(0,16);
  el("rmLinkId").value=linkId;
  el("rmTitleIn").value=pre.title||auto.title||"";
  el("rmShop").value=sp.shop||pre.shop||auto.shop||"";
  rmAutoIdentity={title:el("rmTitleIn").value,shop:el("rmShop").value};
  el("rmItem").value=pre.item||"";
  el("rmBefore").value=pre.before||"";
  el("rmAfter").value=pre.after||"";
  el("rmReason").value=pre.reason||"";
  el("rmNext").value=pre.next||"";
  el("rmGoal").value=pre.goal||"净利润";
  el("rmConcl").value=pre.concl||"待观察";
  el("rmStat").value=pre.gstat||"进行中";
  el("rmIdentity").open=!linkId;
  rmUpdateIdentitySummary();
  Object.keys(RM_QUICK_FIELDS).forEach(rmRenderQuick);
  el("recModal").classList.add("show");
  el("recModal").querySelector(".mbody").scrollTop=0;
  hint("");
  requestAnimationFrame(()=>{ if(el("recModal").classList.contains("show")) el(linkId?"rmItem":"rmLinkId").focus({preventScroll:true}); });
}
function closeForm(){
  el("recModal").classList.remove("show"); editingId=null; planEditingId=null; reviewPlanId=null; reviewForm=false; newPlanExtra=null; formMode="rec";
  el("rmTimeFld").style.display="";
  el("rmSave").textContent="保存记录";
  el("rmToList").style.display="";
  el("rmPlanFld").classList.remove("full");
  clearTimeout(rmTipTimer);
  clearTimeout(rmIdentityTimer);
  if(rmReturnFocus&&rmReturnFocus.isConnected) rmReturnFocus.focus({preventScroll:true});
}

el("rmPlatform").addEventListener("change",()=>{ el("rmPlatform").dataset.touched="1"; fillPlans(); fillShopList(); rmUpdateIdentitySummary(); });
function rmMatchIdentity(){
  clearTimeout(rmIdentityTimer);
  const id=el("rmLinkId").value.trim();
  if(id===rmMatchedLinkId) return;
  rmMatchedLinkId=id;
  if(!id){ rmUpdateIdentitySummary(); return; }
  const rs=recsOf(id), a=autoFillFromLink(id);
  if(!el("rmTitleIn").value||el("rmTitleIn").value===rmAutoIdentity.title) el("rmTitleIn").value=a.title||"";
  if(!el("rmShop").value||el("rmShop").value===rmAutoIdentity.shop) el("rmShop").value=a.shop||"";
  rmAutoIdentity={title:a.title||"",shop:a.shop||""};
  if(a.platform&&!el("rmPlatform").dataset.touched){
    if(![...el("rmPlatform").options].some(o=>o.value===a.platform)) el("rmPlatform").add(new Option(a.platform,a.platform));
    el("rmPlatform").value=a.platform; fillPlans(); fillShopList();
  }
  rmUpdateIdentitySummary();
  if(products()?.byCode.get(norm(id))?.size>1) hint("多家店铺存在同一编号，请指定店铺",true);
  else if(rs.length) hint(`已匹配 ${rs.length} 条历史记录，最近一条：${String(rs[0].time||"").slice(0,10)}`);
  else if(a.title||a.shop) hint(`已从利润表带入${[a.platform,a.shop].filter(Boolean).join("-")||"标题与店铺"}`);
  else hint("利润表和历史记录里都没有这个链接 ID，请确认是否正确",true);
}
el("rmLinkId").addEventListener("change",rmMatchIdentity);
el("rmLinkId").addEventListener("input",()=>{
  clearTimeout(rmIdentityTimer);
  rmIdentityTimer=setTimeout(()=>{ if(el("recModal").classList.contains("show")) rmMatchIdentity(); },350);
});
for(const id of ["rmLinkId","rmShop","rmTitleIn"]) el(id).addEventListener("input",rmUpdateIdentitySummary);
for(const key of Object.keys(RM_QUICK_FIELDS)) el(RM_QUICK_FIELDS[key].id).addEventListener("input",()=>rmRenderQuick(key));

el("recModal").addEventListener("paste",e=>{
  if(e.target.dataset.rmqDraft!=="item") return;
  const text=e.clipboardData?.getData("text");
  if(!text||!/[\r\n]/.test(text)) return;
  e.preventDefault();
  const input=e.target, value=text.replace(/\s*[\r\n]+\s*/g," ");
  input.setRangeText(value,input.selectionStart,input.selectionEnd,"end");
  input.dispatchEvent(new Event("input",{bubbles:true}));
});
el("recModal").addEventListener("input",e=>{
  if(e.target.matches("[data-rmq-draft]")) rmQuickState(e.target.dataset.rmqDraft).draft=e.target.value;
});
el("recModal").addEventListener("click",async e=>{
  const button=e.target.closest("[data-rmq-action]"); if(!button) return;
  const root=button.closest("[data-rm-quick]"), key=root&&root.dataset.rmQuick, cfg=RM_QUICK_FIELDS[key]; if(!cfg) return;
  const ui=rmQuickState(key), action=button.dataset.rmqAction, index=Number(button.dataset.rmqIndex), target=el(cfg.id);
  ui.error="";
  if(action==="apply"){
    const text=rmQuickOptions[key][index]; if(text==null) return;
    if(key==="item"&&/[\r\n]/.test(text)){
      ui.editor=true; ui.editIndex=index; ui.draft=text.replace(/\s*[\r\n]+\s*/g," ");
      ui.error="这条旧快捷项含有换行，请核对单行内容后保存。"; rmRenderQuick(key); el("rmQuickDraft-item").focus(); return;
    }
    if(key==="item") target.value=text;
    else if(!("\n"+target.value.trim().replace(/\r\n/g,"\n")+"\n").includes("\n"+text.replace(/\r\n/g,"\n")+"\n")) target.value=target.value?target.value.replace(/\s+$/,"")+"\n"+text:text;
    target.dispatchEvent(new Event("input",{bubbles:true}));
    target.focus({preventScroll:true}); target.setSelectionRange(target.value.length,target.value.length);
    return;
  }
  if(action==="manage") ui.managing=!ui.managing;
  if(action==="add"||action==="edit"){
    ui.editor=true; ui.editIndex=action==="edit"?index:-1;
    ui.draft=action==="edit"?rmQuickOptions[key][index]:target.value.trim();
    if(key==="item") ui.draft=ui.draft.replace(/\s*[\r\n]+\s*/g," ");
  }
  if(action==="cancel"){ ui.editor=false; ui.draft=""; ui.editIndex=-1; }
  if(action==="save"){
    const text=ui.draft.trim();
    if(!text) ui.error="请先填写快捷项内容。";
    else if(text.length>500) ui.error="快捷项请控制在 500 个字符以内。";
    else if(rmQuickOptions[key].some((value,i)=>value===text&&i!==ui.editIndex)) ui.error="这个快捷项已经存在，无需重复添加。";
    else{
      const values=rmQuickOptions[key].slice();
      if(ui.editIndex>=0) values[ui.editIndex]=text; else values.push(text);
      if(!await rmPersistQuickOptions(Object.assign({},rmQuickOptions,{[key]:values}))) ui.error="未能保存到本机，请检查浏览器存储空间后重试。";
      else{ ui.editor=false; ui.draft=""; ui.editIndex=-1; }
    }
  }
  if(action==="remove"){
    const values=rmQuickOptions[key].filter((_,i)=>i!==index);
    if(!await rmPersistQuickOptions(Object.assign({},rmQuickOptions,{[key]:values}))) ui.error="未能保存删除结果，请稍后重试。";
    else{ ui.editor=false; ui.draft=""; ui.editIndex=-1; }
  }
  rmRenderQuick(key);
  if(ui.editor&&(action==="add"||action==="edit"||action==="save")){
    const input=el("rmQuickDraft-"+key); input.focus({preventScroll:true});
  }
});
el("recModal").addEventListener("keydown",e=>{
  if(e.key==="Escape"){
    e.preventDefault(); e.stopPropagation();
    const root=e.target.closest("[data-rm-quick]");
    if(root&&rmQuickState(root.dataset.rmQuick).editor){ const ui=rmQuickState(root.dataset.rmQuick); ui.editor=false; ui.error=""; rmRenderQuick(root.dataset.rmQuick); el(RM_QUICK_FIELDS[root.dataset.rmQuick].id).focus(); }
    else closeForm();
    return;
  }
  if(e.key==="Tab"){
    const focusable=[...el("recModal").querySelectorAll("button,input,select,textarea,summary")].filter(node=>!node.disabled&&node.getClientRects().length);
    const first=focusable[0],last=focusable[focusable.length-1];
    if(e.shiftKey&&document.activeElement===first){ e.preventDefault(); last.focus(); }
    else if(!e.shiftKey&&document.activeElement===last){ e.preventDefault(); first.focus(); }
  }
});

/* 表单取数：记一笔和调整计划共用同一套字段 */
function readFormData(){
  const shopRaw=el("rmShop").value.trim();
  const spSave=splitShop(shopRaw);
  return {
    time:el("rmTime").value, platform:spSave.platform||el("rmPlatform").value,
    linkId:el("rmLinkId").value.trim(),
    title:el("rmTitleIn").value.trim(), shop:spSave.shop||shopRaw,
    plan:el("rmPlan").value, item:el("rmItem").value.trim(),
    before:el("rmBefore").value.trim(), after:el("rmAfter").value.trim(),
    reason:el("rmReason").value.trim(), next:el("rmNext").value.trim(),
    goal:el("rmGoal").value, concl:el("rmConcl").value, gstat:el("rmStat").value
  };
}
function saveShopFromRec(data){
  if(!data.shop) return;
  const arr=shops[data.platform]||(shops[data.platform]=[]);
  if(arr.indexOf(data.shop)<0) arr.push(data.shop);
  saveShops();
}
/* 计划与记录共用同一套字段，差别只有「时间」：写计划时把 time 摘掉，其余原样保留 */
function planPayload(data){
  const plan=Object.assign({},data);
  delete plan.time;
  return plan;
}
/* 唯一的入清单出口：新建计划、记一笔里「加入清单」都走这里，保证两条路存的东西完全一致 */
async function planAdd(data,extra){
  const item=Object.assign({
    id:"pl"+Date.now()+"_"+Math.random().toString(36).slice(2,7),
    createdAt:new Date().toISOString(),
    updatedAt:new Date().toISOString()
  },planPayload(data),extra||{});
  await loadLedger(s=>{
    if(item.reviewTask&&s.plans.some(p=>recordKey(p)===recordKey(item))) throw new Error("该链接已有待办");
    s.plans.push(item);
  });
  saveShopFromRec(data);
  try{ window.dispatchEvent(new CustomEvent("board:plan-added",{detail:{plan:item}})); }catch(_){}
  return item;
}

el("rmSave").addEventListener("click",formSubmit(async()=>{
  const data=readFormData();
  /* ---- 调整计划：只存待办，不占调整记录、不落时间 ---- */
  if(formMode==="plan"){
    if(!data.platform&&!reviewForm){ rmFocusIdentity("rmPlatform"); return hint("请选择平台",true); }
    if(!data.linkId){ rmFocusIdentity("rmLinkId"); return hint("请填写链接 ID——它是记录的唯一主体",true); }
    const wasEdit=!!planEditingId;
    if(wasEdit){
      const plan=planPayload(data);
      const expected=formOriginal;
      await loadLedger(s=>editLedgerRow(s.plans,expected,plan));
      saveShopFromRec(data);
    }else{
      if(newPlanExtra&&planList.some(p=>recordKey(p)===recordKey(data))) return hint("该链接已有待办，可在调整计划中查看",true);
      await planAdd(data,newPlanExtra);
    }
    closeForm(); renderPlanList();
    toast(wasEdit?"计划已更新":"计划已保存","ok");
    return;
  }
  const wasEdit=!!editingId;
  if(!data.time) return hint("请填写调整时间",true);
  if(!data.platform){ rmFocusIdentity("rmPlatform"); return hint("请选择平台",true); }
  if(!data.linkId){ rmFocusIdentity("rmLinkId"); return hint("请填写链接 ID——它是记录的唯一主体",true); }
  if(reviewPlanId){
    if(!data.item){ el("rmItem").focus(); return hint("请写下实际做过的调整",true); }
    const id=reviewPlanId, source=planList.find(p=>String(p.id)===String(id));
    if(!source || recordKey(source)!==recordKey(data)) return hint("请核对来源待办的链接 ID",true);
    await planConfirm(id,data,formOriginal); closeForm(); return;
  }
  if(editingId){
    const expected=formOriginal;
    await loadLedger(s=>editLedgerRow(s.records,expected,data));
  }else{
    const at=new Date().toISOString();
    await loadLedger(s=>s.records.push({...data,id:newLedgerId(),createdAt:at,updatedAt:at}));
  }
  saveShopFromRec(data);
  closeForm(); toast(wasEdit?"已更新":"已保存","ok");
}));
el("rmToList").addEventListener("click",formSubmit(async()=>{
  if(formMode!=="rec"||editingId||reviewPlanId) return;
  const data=readFormData();
  if(!data.platform){ rmFocusIdentity("rmPlatform"); return hint("请选择平台",true); }
  if(!data.linkId){ rmFocusIdentity("rmLinkId"); return hint("请填写链接 ID——它是记录的唯一主体",true); }
  /* 同商品同调整项可能是有意的第二次调整，所以只提示不拦截 */
  const key=recordKey(data);
  const same=planList.filter(p=>recordKey(p)===key&&String(p.item||"")===String(data.item||"")).length;
  await planAdd(data,{src:"rec"});
  closeForm(); renderPlanList();
  toast(same
    ?`已加入清单：该商品现在有 ${same+1} 个「${data.item||"未填调整项"}」计划，执行前先核对别重复`
    :"已加入清单（不记时间）：改完在「🗓 调整计划」里点「✅ 已调整」入账");
}));
el("rmCancel").addEventListener("click",closeForm);
el("rmClose").addEventListener("click",closeForm);
el("recModal").addEventListener("click",e=>{ if(e.target.id==="recModal") closeForm(); });

/* ---------- 调整计划：列表、编辑、删除、确认入账 ---------- */
function paintPlanCnt(){
  const n=planList.length, badge=el("planCnt");
  if(badge){ badge.textContent=n; badge.style.display=n?"":"none"; }
  const h=el("planHint");
  if(h) h.textContent=n
    ?`共 ${n} 个待办 · 实际操作后再记入调整记录`
    :"先保存待办，完成实际操作后再入账";
}
function planBuiltAt(p){
  const t=Date.parse(p.createdAt||"")||0;
  if(!t) return "";
  const d=new Date(t);
  return `${d.getMonth()+1}/${d.getDate()} 建立`;
}
function needsActualAdjustment(p){ return p.reviewTask===true||p.src==="ai"; }
function renderPlanList(){
  const box=el("planList");
  if(!box) return;
  paintPlanCnt();
  if(!planList.length){
    box.innerHTML='<div class="plempty"><b>还没有调整计划</b>把打算怎么调先写下来（平台、链接、改什么、改成多少）：可以在「记一笔」里填完点「＋ 加入清单」，也可以点下方「＋ 新建计划」。等真的改完再回来点「✅ 已调整」，会按那时的确认时间记成一条正常的调整记录。</div>';
    return;
  }
  const list=planList.slice().sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
  box.innerHTML=list.map(p=>{
    const id=H(String(p.id||""));
    const title=p.title||("链接 "+String(p.linkId||""));
    const meta=[p.platform,p.shop].filter(Boolean).map(H).join(" · ");
    const chg=p.reviewTask&&!p.before&&!p.after?`<div class="plchg">${H(p.item||"核查链接表现")}</div>`:(p.item||p.before||p.after)
      ?`<div class="plchg">${p.plan?`<span class="pltype">${H(p.plan)}</span>`:""}<span>${H(p.item||"调整")}</span><b>${H(p.before||"—")}</b><span class="arw">→</span><b>${H(p.after||"—")}</b></div>`
      :"";
    const reason=p.reason?`<div class="plnote"><em>${p.reviewTask?"核查依据":"为什么改"}</em>${H(p.reason)}</div>`:"";
    const next=p.next?`<div class="plnote"><em>后续计划</em>${H(p.next)}</div>`:"";
    const built=planBuiltAt(p);
    const fromRec=p.reviewTask?`<span class="plfrom">链接核查待办</span>`:p.src==="rec"?`<span class="plfrom" title="在「记一笔」里点「加入清单」存进来的">来自记一笔</span>`:(p.src==="ai"?`<span class="plfrom" title="由 AI 诊断或本地 Agent 提议并经确认写入">来自 AI 建议</span>`:"");
    const pid=String(p.linkId||"");
    const idCopy=pid?`<span class="cpy" data-cpy="${H(pid)}" title="点击复制链接ID">⧉</span>`:"";
    return `<div class="plcard" data-plan-id="${id}">
      <div class="plmain">
        <div class="pltitle" title="${H(title)}">${H(title)}</div>
        <div class="plmeta"><span class="plid">ID ${H(pid||"—")}${idCopy}</span>${meta?`<span>${meta}</span>`:""}${fromRec}${built?`<span>${H(built)}</span>`:""}</div>
        ${chg}${reason}${next}
      </div>
      <div class="placts">
        <button type="button" class="btn primary" data-plan-act="confirm" data-plan-id="${id}">${needsActualAdjustment(p)?"记下实际调整":"✅ 已调整"}</button>
        <button type="button" class="btn" data-plan-act="edit" data-plan-id="${id}">编辑</button>
        <button type="button" class="btn danger" data-plan-act="del" data-plan-id="${id}">删除</button>
      </div>
    </div>`;
  }).join("");
}
function openPlans(){
  renderPlanList();
  el("planModal").classList.add("show");
  el("planList").scrollTop=0;
}
function closePlans(){ el("planModal").classList.remove("show"); }
async function planConfirm(id,actual,expected){
  const p=expected||planList.find(x=>String(x.id)===String(id));
  if(!p) return;
  if(needsActualAdjustment(p) && !actual){
    closePlans();
    openForm(Object.assign({},p,{id:null,reviewTask:true,plan:"",item:"",before:"",after:"",time:nowLocal()}),"rec");
    formOriginal={...p}; reviewPlanId=p.id; el("rmHead").textContent="记下实际做过的调整"; el("rmToList").style.display="none";
    return;
  }
  const data=Object.assign({},p,actual);
  delete data.id; delete data.createdAt; delete data.updatedAt; delete data.src; delete data.reviewTask; delete data.reviewBaseline;
  const rec=Object.assign({},data,{
    id:"from-plan:"+String(p.id),
    time:actual?.time||nowLocal(),
    createdAt:new Date().toISOString(),
    updatedAt:new Date().toISOString(),
    planId:String(p.id)
  });
  const added=await loadLedger(s=>{
    if(s.records.some(r=>String(r.planId||"")===String(id))){ s.plans=s.plans.filter(x=>String(x.id)!==String(id)); return false; }
    if(s.records.some(r=>String(r.id)===rec.id)) throw new Error("记录编号已存在，请核对备份");
    editLedgerRow(s.plans,p,null);
    s.records.push(rec); return true;
  }).catch(async error=>{
    const current=await ledgerTransaction().catch(()=>null);
    if(current?.state.plans.some(x=>String(x.id)===String(id))) throw new Error("入账失败，计划已保留。"+error.message);
    throw error;
  });
  if(!added){ toast("这项计划已经入账"); return; }
  saveShopFromRec(rec);
  toast("已按确认时间 "+rec.time.replace("T"," ")+" 记入调整记录");
}
async function planRemove(id){
  const p=planList.filter(x=>String(x.id)===String(id))[0];
  if(!p) return;
  await loadLedger(s=>editLedgerRow(s.plans,p,null));
  toast("计划已删除","warn");
}

/* ---------- 导出调整计划：手写 store-only ZIP 生成 xlsx（不引第三方库，单文件版同样可用） ---------- */
const PL_COLS=[
  {t:"平台",w:10},{t:"店铺",w:20},{t:"链接ID",w:16},{t:"产品标题",w:44},
  {t:"计划类型",w:18},{t:"调整项",w:16},{t:"改动前",w:11},{t:"改动后",w:11},
  {t:"修改原因",w:46},{t:"后续计划",w:38}
];
const PL_CRC=(()=>{
  const t=new Uint32Array(256);
  for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1); t[n]=c>>>0; }
  return t;
})();
function plCrc32(u8){ let c=0xFFFFFFFF; for(let i=0;i<u8.length;i++) c=PL_CRC[(c^u8[i])&255]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }
function plXml(s){
  return String(s==null?"":s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,"")
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}
function plColName(i){ let s=""; i++; while(i>0){ const m=(i-1)%26; s=String.fromCharCode(65+m)+s; i=Math.floor((i-1)/26); } return s; }
/* ZIP：只用 store（不压缩），xlsx 本来就不要求 deflate，Excel 能正常打开 */
function plZip(files){
  const enc=new TextEncoder(), now=new Date();
  const dosTime=((now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1))&0xFFFF;
  const dosDate=((((now.getFullYear()-1980)&127)<<9)|((now.getMonth()+1)<<5)|now.getDate())&0xFFFF;
  const chunks=[],central=[]; let offset=0;
  for(const f of files){
    const name=enc.encode(f.name), data=typeof f.data==="string"?enc.encode(f.data):f.data, crc=plCrc32(data);
    const lh=new Uint8Array(30+name.length), ld=new DataView(lh.buffer);
    ld.setUint32(0,0x04034b50,true); ld.setUint16(4,20,true); ld.setUint16(6,0x0800,true);
    ld.setUint16(8,0,true); ld.setUint16(10,dosTime,true); ld.setUint16(12,dosDate,true);
    ld.setUint32(14,crc,true); ld.setUint32(18,data.length,true); ld.setUint32(22,data.length,true);
    ld.setUint16(26,name.length,true); ld.setUint16(28,0,true); lh.set(name,30);
    chunks.push(lh,data);
    const ch=new Uint8Array(46+name.length), cd=new DataView(ch.buffer);
    cd.setUint32(0,0x02014b50,true); cd.setUint16(4,20,true); cd.setUint16(6,20,true);
    cd.setUint16(8,0x0800,true); cd.setUint16(10,0,true); cd.setUint16(12,dosTime,true); cd.setUint16(14,dosDate,true);
    cd.setUint32(16,crc,true); cd.setUint32(20,data.length,true); cd.setUint32(24,data.length,true);
    cd.setUint16(28,name.length,true); cd.setUint32(42,offset,true);
    ch.set(name,46); central.push(ch);
    offset+=lh.length+data.length;
  }
  const cdSize=central.reduce((a,b)=>a+b.length,0);
  const eocd=new Uint8Array(22), ev=new DataView(eocd.buffer);
  ev.setUint32(0,0x06054b50,true);
  ev.setUint16(8,central.length,true); ev.setUint16(10,central.length,true);
  ev.setUint32(12,cdSize,true); ev.setUint32(16,offset,true);
  const all=chunks.concat(central,[eocd]);
  const out=new Uint8Array(all.reduce((a,b)=>a+b.length,0));
  let p=0; for(const c of all){ out.set(c,p); p+=c.length; }
  return out;
}
function plSheetXml(rows){
  const last=plColName(PL_COLS.length-1)+rows.length;
  const cols=PL_COLS.map((c,i)=>`<col min="${i+1}" max="${i+1}" width="${c.w}" customWidth="1"/>`).join("");
  const body=rows.map((row,ri)=>`<row r="${ri+1}"${ri===0?' ht="26" customHeight="1"':""}>`+row.map((v,ci)=>{
    const ref=plColName(ci)+(ri+1), style=ri===0?1:(ri%2===0?3:2), text=String(v==null?"":v).slice(0,32000);
    if(ri>0&&(ci===6||ci===7)&&/^-?\d+(\.\d{1,6})?$/.test(text)) return `<c r="${ref}" s="${style}"><v>${text}</v></c>`;
    if(!text) return `<c r="${ref}" s="${style}"/>`;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${plXml(text)}</t></is></c>`;
  }).join("")+`</row>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${last}"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>${cols}</cols><sheetData>${body}</sheetData><autoFilter ref="A1:${last}"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}
const PL_XLSX_STYLES=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><color rgb="FF1F2733"/><name val="微软雅黑"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font><font><sz val="10.5"/><color rgb="FF1F2733"/><name val="微软雅黑"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2F81F7"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF3F7FD"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFDCE4EE"/></left><right style="thin"><color rgb="FFDCE4EE"/></right><top style="thin"><color rgb="FFDCE4EE"/></top><bottom style="thin"><color rgb="FFDCE4EE"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
function plXlsxBytes(rows){
  const files=[
    {name:"[Content_Types].xml",data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`},
    {name:"_rels/.rels",data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
    {name:"xl/workbook.xml",data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="调整计划" sheetId="1" r:id="rId1"/></sheets></workbook>`},
    {name:"xl/_rels/workbook.xml.rels",data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`},
    {name:"xl/styles.xml",data:PL_XLSX_STYLES},
    {name:"xl/worksheets/sheet1.xml",data:plSheetXml(rows)}
  ];
  return plZip(files);
}
function planExportXlsx(){
  if(!planList.length) return toast("清单是空的，没有可导出的计划");
  const list=planList.slice().sort((a,b)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
  const rows=[PL_COLS.map(c=>c.t)].concat(list.map(p=>[
    p.platform||"",p.shop||"",p.linkId||"",p.title||"",p.plan||"",p.item||"",p.before||"",p.after||"",p.reason||"",p.next||""
  ]));
  const blob=new Blob([plXlsxBytes(rows)],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
  const a=document.createElement("a");
  a.href=URL.createObjectURL(blob);
  a.download="调整计划-"+today().replace(/-/g,"")+".xlsx";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  toast(`已导出 ${list.length} 个计划（Excel）`);
}
el("planExport").addEventListener("click",planExportXlsx);
el("btnPlans").addEventListener("click",openPlans);
el("planNew").addEventListener("click",()=>openForm({},"plan"));
el("planClose").addEventListener("click",closePlans);
el("planDone").addEventListener("click",closePlans);
el("planModal").addEventListener("click",e=>{ if(e.target.id==="planModal") closePlans(); });
el("planList").addEventListener("click",ledgerHandler(async e=>{
  const btn=e.target.closest("[data-plan-act]");
  if(!btn) return;
  const id=btn.dataset.planId, act=btn.dataset.planAct;
  if(act==="edit"){
    const p=planList.filter(x=>String(x.id)===String(id))[0];
    if(p) openForm(p,"plan");
    return;
  }
  if(act==="confirm"&&planList.some(p=>String(p.id)===id&&needsActualAdjustment(p))){
    await planConfirm(id);
    return;
  }
  /* 确认/删除都改成两步：第一次点变成「再点一次」，3 秒内再点才执行，防误触 */
  if(btn.dataset.arm!=="1"){
    btn.dataset.arm="1";
    btn.dataset.label=btn.textContent;
    btn.textContent=act==="confirm"?"确认写入？":"确认删除？";
    setTimeout(()=>{ if(btn.isConnected){ btn.dataset.arm=""; btn.textContent=btn.dataset.label; } },3000);
    return;
  }
  if(act==="confirm") await planConfirm(id);
  else if(act==="del") await planRemove(id);
}));
paintPlanCnt();

/* ---------- 顶栏 / 面板 / 台账事件 ---------- */
el("btnNewRec").addEventListener("click",()=>openForm({}));
el("lgRange").addEventListener("click",e=>{
  const t=e.target.closest(".vtab"); if(!t) return;
  lgRange=t.dataset.r;
  el("lgRange").querySelectorAll(".vtab").forEach(x=>selectGroupButton(x,x===t));
  paintLgFilters(); renderLedger();
});
el("lgShopBtn").addEventListener("click",()=>{
  const cnt={};
  recList.forEach(r=>{ const s=r.shop||""; if(s) cnt[s]=(cnt[s]||0)+1; });
  const items=Object.keys(cnt).sort((a,b)=>a.localeCompare(b,"zh")).map(s=>({value:s,label:s,count:cnt[s]}));
  if(!items.length) return toast("还没有带店铺的记录");
  mpOpen({title:"筛选店铺（可多选）",items,sel:lgShops,anchor:"#lgShopBtn",onOk:sel=>{
    lgShops=new Set(sel); paintLgShopBtn(); paintLgFilters(); renderLedger();
  }});
});
function paintLgShopBtn(){
  const b=el("lgShopBtn"); if(!b) return;
  const v=b.querySelector(".fchip-v");
  if(v) v.textContent = lgShops.size ? `${lgShops.size} 个店铺` : "全部店铺";
  b.title = lgShops.size ? `已筛选 ${lgShops.size} 个店铺，点击修改` : "勾选一个或多个店铺，只看这些店铺的记录";
}
/* 胶囊当前值 / on 态 / 重置按钮：初次渲染、切筛选项、代码重置都要调 */
function paintLgFilters(){
  const one=(chipId,selId)=>{
    const chip=el(chipId), sel=el(selId); if(!chip||!sel) return;
    const v=chip.querySelector(".fchip-v");
    const on=!!sel.value;
    if(v){ const o=sel.options[sel.selectedIndex]; v.textContent=on?((o&&o.text)||""):"全部"; }
    chip.classList.toggle("on",on);
  };
  one("lgVerdictChip","lgVerdict");
  one("lgStatusChip","lgStatus");
  const rc=el("lgRangeChip");
  if(rc) rc.classList.toggle("on", lgRange!=="30");
  const anyOn = lgRange!=="30" || lgShops.size>0 || !!el("lgVerdict").value || !!el("lgStatus").value || !!el("lgSearch").value;
  const rb=el("lgReset"); if(rb) rb.classList.toggle("hidden",!anyOn);
}
el("lgReset").addEventListener("click",()=>{
  lgRange="30"; lgShops=new Set(); lgVerdict=""; lgStatus=""; lgKw="";
  el("lgRange").querySelectorAll(".vtab").forEach(x=>selectGroupButton(x,x.dataset.r==="30"));
  el("lgVerdict").value=""; el("lgStatus").value=""; el("lgSearch").value="";
  paintLgShopBtn(); paintLgFilters(); renderLedger();
});
el("lgList").addEventListener("change",e=>{
  const input=e.target.closest("input[data-lg-select]"); if(!input) return;
  const key=input.dataset.lgSelect; if(!key) return;
  if(input.checked) lgSelected.add(key); else lgSelected.delete(key);
  renderLedger();
});
el("lgSelectVisible").addEventListener("click",()=>{
  const visible=new Set(ledgerGroups().gs.map(g=>g.key).filter(Boolean));
  if(!visible.size) return;
  const clear=[...visible].every(key=>lgSelected.has(key));
  visible.forEach(key=>clear?lgSelected.delete(key):lgSelected.add(key));
  renderLedger();
});
el("lgClearSelected").addEventListener("click",()=>{
  lgSelected.clear();
  renderLedger();
});
el("lgDeleteSelected").addEventListener("click",ledgerHandler(async()=>{
  const selected=[...lgSelected].filter(key=>recList.some(r=>recordKey(r)===key));
  const targets=recList.filter(r=>lgSelected.has(recordKey(r)));
  if(!selected.length||!targets.length) return toast("没有可删除的商品记录","warn");
  const details=selected.map(key=>{
    const records=targets.filter(r=>recordKey(r)===key);
    const latest=records.slice().sort((a,b)=>String(b.time||"").localeCompare(String(a.time||"")))[0];
    return `${latest.title||latest.product||"未命名商品"}（ID ${latest.linkId}，${records.length} 条）`;
  });
  const shown=details.slice(0,3).join("、")+(details.length>3?` 等 ${details.length} 个商品`:"");
  await loadLedger(s=>targets.forEach(r=>editLedgerRow(s.records,r,null)));
  lgSelected.clear();
  toast(`已删除 ${selected.length} 个商品的 ${targets.length} 条调整记录（${shown}）`, {kind:"warn", action:{label:"撤销", fn:ledgerHandler(async()=>{
    await loadLedger(s=>importLedger(s,targets,[])); toast("已恢复本次删除的记录",{kind:"ok"});
  })}});
}));
el("lgVerdict").addEventListener("change",e=>{ lgVerdict=e.target.value; paintLgFilters(); renderLedger(); });
el("lgStatus").addEventListener("change",e=>{ lgStatus=e.target.value; paintLgFilters(); renderLedger(); });
let lgTimer=null;
el("lgSearch").addEventListener("input",e=>{ clearTimeout(lgTimer); paintLgFilters(); lgTimer=setTimeout(()=>{ lgKw=e.target.value; renderLedger(); },200); });
document.addEventListener("keydown",e=>{
  if(e.key!=="Escape") return;
  const vp=el("viewPop"); if(vp&&vp.style.display==="flex"){ hideViewPop(); return; }
  const cp=el("colPop"); if(cp&&cp.style.display==="flex"){ hideColPop(); return; }
  if(el("recModal").classList.contains("show")){ closeForm(); return; }
  if(el("planModal").classList.contains("show")){ closePlans(); return; }
});

/* ---------- 备份 ---------- */
el("lgExport").addEventListener("click",ledgerHandler(async()=>{
  const {state}=await ledgerTransaction();
  const data={app:"投放利润看板",version:3,exportedAt:new Date().toISOString(),shops:shops,...state,linkImgs:linkImgs,recordQuickOptions:rmQuickOptions};
  const blob=new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
  const a=document.createElement("a");
  a.href=URL.createObjectURL(blob);
  a.download="投放调整记录-"+today().replace(/-/g,"")+".json";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  toast(`已导出 ${data.records.length} 条记录`+(data.plans.length?`、${data.plans.length} 个调整计划`:""));
}));
el("lgImport").addEventListener("click",()=>el("lgFile").click());
el("lgFile").addEventListener("change",e=>{
  const f=e.target.files[0]; e.target.value="";
  if(!f) return;
  const rd=new FileReader();
  rd.onload=ledgerHandler(async()=>{
    let arr=null;
    let j=null;
    try{ j=JSON.parse(rd.result); }catch(err){}
    arr=Array.isArray(j)?j:(j&&Array.isArray(j.records)?j.records:null);
    if(!arr) return toast("文件格式不对，需要本工具导出的 JSON");
    const {add,addPlan}=await loadLedger(s=>importLedger(s,arr,Array.isArray(j.plans)?j.plans:[]));
    const quickSaved=await rmMergeQuickOptions(j&&j.recordQuickOptions);
    if(j&&j.linkImgs&&typeof j.linkImgs==="object"){
      let n=0;
      for(const k of Object.keys(j.linkImgs)){
        const v=String(j.linkImgs[k]||"").trim(); if(!v) continue;
        const key=normImgKey(k);
        if(key&&linkImgs[key]!==v){ linkImgs[key]=v; n++; }
      }
      if(n){ saveImgs(); }
    }
    if(j&&j.shops&&typeof j.shops==="object"){
      for(const p of Object.keys(j.shops)){
        const list=Array.isArray(j.shops[p])?j.shops[p]:[];
        if(!Array.isArray(shops[p])) shops[p]=[];
        for(const s of list){ if(s&&shops[p].indexOf(s)<0) shops[p].push(s); }
      }
      saveShops();
    }
    toast((add?`已导入 ${add} 条记录`+(Object.keys(linkImgs).length?`（含 ${Object.keys(linkImgs).length} 个商品图）`:""):"没有新增记录（全部已存在）")+(addPlan?` · 计划 +${addPlan}`:"")+(j&&j.recordQuickOptions?(quickSaved?" · 快捷项已合并":" · 快捷项保存失败，请重试"):""));
  });
  rd.readAsText(f,"utf-8");
});

/* ---------- 视图切换接管 ---------- */
const __switchView=switchView;
switchView=function(v){
  const aw=el("aiWrap");
  el("promo").classList.toggle("hidden",v!=="promo");
  if(v==="promo" && !el("prSite")) window.__promo?.draw();
  if(v==="ai"||v==="promo"){
    viewMode=v;
    paintTopbarMode(v);
    paintViewTabs(v);
    ["statsBar","tableWrap","pager","sumWrap","dateCtrl","dateSumTableWrap","ledgerWrap"].forEach(id=>{ const n=el(id); if(n) n.classList.add("hidden"); });
    if(aw) aw.classList.toggle("hidden",v!=="ai");
    try{ window.dispatchEvent(new CustomEvent("board:view",{detail:{view:v}})); }catch(_){}
    return;
  }
  if(aw) aw.classList.add("hidden");
  if(v==="ledger"){
    viewMode="ledger";
    paintTopbarMode("ledger");
    paintViewTabs("ledger");
    ["statsBar","tableWrap","pager","sumWrap","dateCtrl","dateSumTableWrap"].forEach(id=>{ const n=el(id); if(n) n.classList.add("hidden"); });
    el("ledgerWrap").classList.remove("hidden");
    renderLedger();
    try{ window.dispatchEvent(new CustomEvent("board:view",{detail:{view:"ledger"}})); }catch(_){}
    return;
  }
  el("ledgerWrap").classList.add("hidden");
  __switchView(v);
  try{ window.dispatchEvent(new CustomEvent("board:view",{detail:{view:v}})); }catch(_){}
};

const __loadCSVText=loadCSVText;
loadCSVText=function(t,n,basis){
  _pidx=null;
  __loadCSVText(t,n,basis);
  if(viewMode==="ledger") renderLedger();
};

function refreshAll(){
  try{ render(); }catch(e){}
  if(viewMode==="ledger") renderLedger();
  if(typeof V!=="undefined"&&V&&el("drawer").classList.contains("open")){ try{ renderV(); }catch(e){} }
  el("ledgerCnt").textContent=recList.length;
  try{ window.dispatchEvent(new CustomEvent("board:data-changed",{detail:{reason:"record"}})); }catch(_){}
}

/* 折线图上要标记的调整日：链接主体→该链接记录；店铺主体→该店铺所有链接的记录 */
function vChartMarks(){
  const one=r=>({date:String(r.time||"").slice(0,10),label:r.item||r.plan||"调整",id:r.id,linkId:r.linkId});
  const id=(typeof vAdjId==="function")?vAdjId():"";
  if(id) return drawerRecords(id).map(one);
  const f=(typeof vTop==="function")?vTop():null;
  if(f&&f.shop){
    const name=splitShop(f.shop||"").shop||String(f.shop||"");
    return recList.filter(r=>(splitShop(r.shop||"").shop||String(r.shop||""))===name).map(one);
  }
  return [];
}
window.__chart={
  series:dailySeries,
  svg:chartSvg,
  hover:attachChartHover,
  chips:()=>metChipsHtml(chartMets()),
  marks:()=>vChartMarks()
};
window.__rec={
  list:id=>drawerRecords(id),
  card:cardHtml,
  label:shopLabel,
  title:r=>r?(r.title||r.product||"（未填标题）"):"—"
};
/* 抽屉图表：指标芯片点选 */
document.addEventListener("click",e=>{
  const c=e.target.closest("#dMetBox .mchip[data-mk]");
  if(!c) return;
  e.preventDefault(); e.stopPropagation();
  const k=c.dataset.mk;
  let sel=chartMets().slice();
  if(sel.includes(k)){
    if(sel.length<=1){ toast("至少保留一项指标"); return; }
    sel=sel.filter(x=>x!==k);
  }else sel.push(k);
  setChartMets(CHART_METS.map(m=>m.k).filter(x=>sel.includes(x)));
  if(typeof V!=="undefined"&&V) renderV();
},true);

/* ---------- 看板桥接接口（供扩展专属模块如 ai.js 读取数据与复用组件） ---------- */
window.__board={
  getRows:()=>ROWS,
  getHeaders:()=>HEADERS,
  getTableMeta:()=>tableMetaGet(),
  getRecords:()=>recList,
  getPlans:()=>planList,
  getShops:()=>shops,
  getView:()=>viewMode,
  getWinDays:()=>winDays,
  toNum:toNum,
  fmtMoney:fmtMoney,
  calcRoi:calcRoi,
  splitShop:splitShop,
  shopLabel:shopLabel,
  imgOf:imgOf,
  effect:effect,
  verdict:verdict,
  openLink:openRecPanel,
  openLinkDetails:(ids,scope)=>{
    const wanted=new Set(ids.map(norm)), values=new Set();
    for(const row of ROWS){
      const id=row["店铺款式编码"];
      if(wanted.has(norm(id))) values.add(id);
    }
    colFilters={"店铺款式编码":{type:"values",vals:values},"日期":{type:"daterange",a:scope.fromDate,b:scope.toDate}};
    if(scope.productKeys) colFilters["巡检商品"]={type:"values",products:true,vals:new Set(scope.productKeys)};
    if(scope.shops.length) colFilters["店铺名称"]={type:"values",vals:new Set(scope.shops)};
    searchText=""; el("searchInput").value=""; page=1;
    switchView("detail"); render(); el("tableWrap").scrollTop=0;
  },
  openRecord:pre=>openForm(pre||{},"rec"),
  openNewPlan:pre=>openForm(pre||{},"plan"),
  addPlanDirect:planAdd,
  openPlans:()=>openPlans(),
  switchView:v=>switchView(v),
  openMultiPick:cfg=>mpOpen(cfg),
  toast:(msg,opt)=>toast(msg,opt),
  progress:progress,
  showLightbox:src=>{ if(!src) return; const lb=document.getElementById("lightbox"); if(lb){ document.getElementById("lightboxImg").src=src; lb.style.display="flex"; } }
};

/* ---------- 初始化 ---------- */
paintWinChips();
el("ledgerCnt").textContent=recList.length;
if(ledgerChannel) ledgerChannel.onmessage=()=>loadLedger().catch(ledgerError);
if(chromeLedger) chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==="local"&&(changes[REC_KEY]||changes[PLAN_KEY])) loadLedger().catch(ledgerError);
});
window.addEventListener("st:error",()=>toast("本机存储写入失败，修改仍在等待保存",{kind:"err",action:{label:"重试",fn:()=>window.ST.flush().catch(ledgerError)}}));
window.__board.ready=loadLedger().then(seedOnce);
window.__board.ready.then(()=>window.dispatchEvent(new CustomEvent("board:ready"))).catch(ledgerError);
})();

updateSortInfo();
(function init(){
  tableCacheLoad().then(cached => {
    if(cached){
      _noPersist = true; _restoring = true;
      try{ loadCSVText(cached.text, cached.name); }
      catch(err){
        console.error(err);
        tableCacheClear();
        toast("上次保存的表格读不出来了，请重新导入");
      }
      finally{ _noPersist = false; _restoring = false; }
      paintSrcChip();
      return;
    }
    /* 没有索引 = 没保存过：顺手清掉可能残留的 IDB 记录 */
    idbDel(IDB_TABLE).catch(() => {});
    paintSrcChip();
    if(EMBEDDED_CSV_B64 && !EMBEDDED_CSV_B64.startsWith("__")){
      try{
        const bin=atob(EMBEDDED_CSV_B64);
        const bytes=new Uint8Array(bin.length);
        for(let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
        const text=new TextDecoder("utf-8").decode(bytes);
        loadCSVText(text,"内嵌数据");
      }catch(err){ console.error(err); toast("内嵌数据解析失败，请手动导入表格"); }
    }
  }).catch(e => console.error("[table] 恢复失败", e));
  /* 没有任何数据时（也没内嵌样例）不显示分页条，避免空表格下面挂一排翻页按钮 */
  if(!ROWS.length){ const p=$("pager"); if(p) p.style.display="none"; }
})();
function promoEngine() {
  const adapters = {
    pdd: {
      label: "拼多多推广",
      names: ["拼多多", "拼多多推广", "pdd"],
      id: ["商品编号"],
      cost: ["推广花费", "总花费"],
      gmv: ["交易额", "总成交金额"],
    },
    dy: {
      label: "抖店 · 千川",
      names: ["千川", "巨量千川", "抖店", "抖音", "dy"],
      id: ["抖音商品ID"],
      cost: ["总消耗", "整体消耗"],
      gmv: ["整体支付GMV", "支付GMV", "直接成交金额"],
    },
    tb: {
      label: "淘宝 · 万相台",
      names: ["万相台", "淘宝", "淘宝万相台", "tb"],
      id: ["宝贝ID"],
      cost: ["消耗金额"],
      gmv: ["总成交金额"],
    },
  };
  const fields = {
    date: ["日期", "统计日期", "时间", "date"],
    id: ["商品ID", "商品id", "goods_id", "productId"],
    title: ["商品名称", "商品标题", "标题", "title"],
    sku: ["SKU编码", "SKU ID", "sku"],
    plan: ["计划ID", "计划id", "广告计划ID", "planId"],
    platform: ["平台", "platform"],
    shop: ["店铺ID", "店铺id", "shopId"],
    shopName: ["店铺名称", "店铺名"],
    account: ["账号标识"],
    cost: ["消耗", "花费", "推广费", "spend"],
    gmv: ["归因成交额", "成交额", "成交金额", "gmv"],
    orders: ["成交笔数", "成交订单数", "订单数", "支付订单数", "orders"],
    views: ["展现", "展现量", "曝光量", "曝光", "impressions"],
    clicks: ["点击", "点击量", "点击次数", "clicks"],
    ctr: ["点击率", "ctr"],
    cpc: ["点击单价", "平均点击花费", "平均点击单价", "cpc"],
    cvr: ["转化率", "点击转化率", "成交转化率", "cvr"],
    favorites: ["收藏", "收藏量", "收藏数", "收藏次数"],
    cart: ["加购", "加购量", "加购数", "加购次数"],
  };
  const key = (...parts) => JSON.stringify(parts);
  function check(ok, msg) {
    if (!ok) throw Error(msg);
  }
  const text = (x) => String(x ?? "").trim();
  function date(v) {
    const m = /^(\d{4})[-/]?(\d{1,2})[-/]?(\d{1,2})$/.exec(text(v));
    if (!m) return "";
    const d = m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
    return Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d) ? d : "";
  }
  function number(v) {
    let s = text(v);
    if (["", "-", "--", "—", "N/A"].includes(s)) return null;
    s = s.replace(/^[¥￥]/, "").replace(/[元分%]$/, "");
    check(/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s), "数值异常，请检查千分位和小数");
    const n = Number(s.replaceAll(",", ""));
    check(Number.isFinite(n), "数值溢出");
    return n;
  }
  const metrics = ["cost", "gmv", "orders", "views", "clicks", "ctr", "cpc", "cvr", "favorites", "cart"];
  function adapt(platform, raw, unit) {
    const a = adapters[platform];
    check(a, "请选择平台");
    const values = {};
    for (const [k, aliases] of Object.entries(fields)) {
      const hits = Object.keys(raw).filter((h) =>
        [...aliases, ...(a[k] || [])].includes(h.replace(/[（(][元分%][)）]$/, "")),
      );
      check(hits.length <= 1, "指标重复，请保留一列 " + aliases[0]);
      const h = hits[0];
      const v = h ? text(raw[h]) : "";
      if (!metrics.includes(k)) {
        check(
          !h || typeof raw[h] === "string" || raw[h] == null || Number.isSafeInteger(raw[h]),
          "标识需使用文本",
        );
        values[k] = v;
        continue;
      }
      if (k === "cost") check(h, "缺少消耗列");
      let n = number(v);
      // 三平台导出模板未经实店核实，仅按显式单位或手选单位折算，统一存元。
      if (["cost", "gmv", "cpc"].includes(k) && h) {
        const declared = h.match(/[（(]([元分])[)）]$/)?.[1] || v.match(/([元分])$/)?.[1];
        check(!declared || !unit || unit === declared, "金额单位冲突");
        check(declared || unit, "金额列请标注（元）或（分），或手动选单位");
        if (n != null && (declared || unit) === "分") n /= 100;
      }
      if (["ctr", "cvr"].includes(k) && n != null) {
        if (v.endsWith("%") || h.includes("%")) n /= 100;
        check(n >= 0 && n <= 1, "比率请带百分号或填 0～1");
      }
      values[k] = n;
    }
    return values;
  }
  const rowKey = (r) => key(r.store, r.date, r.id, r.plan);
  function batch(shop, input, unit, source, full, auto = false) {
    check(shop && input.length, "请先绑定店铺并选择有效报表");
    const at = new Date().toISOString(),
      batch = crypto.randomUUID(),
      seen = new Set();
    const rows = input.map((raw, i) => {
      const v = adapt(shop.platform, raw, unit),
        prefix = "第 " + (i + 2) + " 行 · ";
      check(!v.platform || adapters[shop.platform].names.includes(v.platform), prefix + "平台不一致");
      check(
        (!v.shop || v.shop === shop.id) &&
          (!v.shopName || v.shopName === shop.name) &&
          (!v.account || v.account === shop.account),
        prefix + "店铺或账号不一致，已阻止导入",
      );
      check(!auto || (v.platform && v.shop), prefix + "缺平台或店铺 ID，需手动核对");
      check(
        v.id && !/^[+-]?[\d.]+e[+-]?\d+$/i.test(v.id) && !["合计", "总计"].includes(v.id),
        prefix + "需要原始文本商品 ID，去掉汇总行",
      );
      const day = date(v.date);
      check(day, prefix + "需要有效逐日日期");
      const row = {
        ...v,
        platform: shop.platform,
        shop: shop.id,
        store: shop.key,
        date: day,
        raw,
        batch,
        at,
        source,
      };
      delete row.account;
      delete row.shopName;
      check(!seen.has(rowKey(row)), prefix + "商品日或计划日重复，请核查报表粒度");
      seen.add(rowKey(row));
      return row;
    });
    check(
      rows.every((r) => !!r.plan === !!rows[0].plan),
      "计划明细与商品汇总不能混合",
    );
    const days = rows.map((r) => r.date).sort();
    return {
      id: batch,
      at,
      store: shop.key,
      unit,
      source,
      grain: rows[0].plan ? "计划日" : "商品日",
      from: days[0],
      to: days.at(-1),
      full,
      rows,
    };
  }
  function merge(state, b) {
    const incoming = new Map(b.rows.map((r) => [rowKey(r), r]));
    let changed = 0,
      removed = 0,
      added = incoming.size;
    const keep = state.rows.filter((r) => {
      if (r.store !== b.store || r.date < b.from || r.date > b.to) return true;
      const next = incoming.get(rowKey(r));
      check(!!r.plan === !!b.rows[0].plan, "同店同日已有另一粒度，禁止叠加");
      if (next) {
        added--;
        if (key(r.raw) !== key(next.raw) || metrics.some((k) => r[k] !== next[k])) {
          check(r.source === b.source, "重叠数据来源不同，请沿用原来源修订");
          changed++;
        } else return true;
        return false;
      }
      if (b.full && r.source === b.source) {
        removed++;
        return false;
      }
      return true;
    });
    const retained = new Set(keep.map(rowKey));
    const rows = keep.concat(b.rows.filter((r) => !retained.has(rowKey(r))));
    return { added, changed, removed, rows };
  }
  const sum = (rows, k) =>
    rows.length && rows.every((r) => Number.isFinite(r[k])) ? rows.reduce((s, r) => s + r[k], 0) : null;
  const ratio = (a, b) => (a != null && b > 0 ? a / b : null);
  function totals(rows) {
    const out = {};
    for (const k of metrics) out[k] = sum(rows, k);
    out.roas = ratio(out.gmv, out.cost);
    for (const [k, a, b] of [
      ["ctr", "clicks", "views"],
      ["cvr", "orders", "clicks"],
      ["cpc", "cost", "clicks"],
    ])
      out[k] = rows.length === 1 && rows[0][k] != null ? rows[0][k] : ratio(out[a], out[b]);
    return out;
  }
  function match(state, shop, erp) {
    const byCode = new Map(),
      bySku = new Map(),
      codes = new Map();
    function add(map, k, c) {
      if (!text(k)) return;
      if (!map.has(k)) map.set(k, new Set());
      map.get(k).add(c);
    }
    for (const r of erp) {
      if (r.店铺名称 !== shop.erp || !r.店铺款式编码) continue;
      const c = r.店铺款式编码;
      codes.set(c, r.商品名称);
      add(byCode, c, c);
      add(byCode, r.商品编码, c);
      add(bySku, r.SKU编码, c);
      add(bySku, r.商品编码, c);
    }
    const history = new Map(state.maps.filter((m) => m.store === shop.key).map((m) => [m.id, m.code]));
    const items = new Map();
    for (const r of state.rows) {
      if (r.store !== shop.key) continue;
      const item = items.get(r.id) || { id: r.id, title: r.title, rows: [], hits: new Set(byCode.get(r.id)) };
      if (r.sku) for (const c of bySku.get(r.sku) || []) item.hits.add(c);
      item.rows.push(r);
      items.set(r.id, item);
    }
    for (const item of items.values()) {
      const code =
        history.get(item.id) || (byCode.has(item.id) && item.hits.size === 1 ? [...item.hits][0] : "");
      item.code = codes.has(code) ? code : "";
      item.manual = history.has(item.id);
    }
    return { codes, items: [...items.values()] };
  }
  function empty() {
    return { format: "ledger-promo-1", revision: 0, shops: [], maps: [], rows: [], batches: [], notes: [] };
  }
  function validate(s) {
    check(
      s?.format === empty().format &&
        ["shops", "maps", "rows", "batches", "notes"].every((k) => Array.isArray(s[k])),
      "备份格式不符",
    );
    const stores = new Map(s.shops.map((x) => [x.key, x]));
    check(
      stores.size === s.shops.length && new Set(s.shops.map((x) => x.erp)).size === stores.size,
      "绑定冲突",
    );
    for (const x of stores.values())
      check(
        Object.hasOwn(adapters, x.platform) &&
          [x.id, x.name, x.account, x.erp].every((v) => typeof v === "string" && v.trim()) &&
          x.key === key(x.platform, x.id),
        "店铺绑定不完整",
      );
    const batches = new Map(s.batches.map((b) => [b.id, b]));
    const keys = new Set(),
      grain = new Map();
    for (const r of s.rows) {
      const x = stores.get(r.store),
        b = batches.get(r.batch),
        d = key(r.store, r.date);
      check(
        x &&
          r.platform === x.platform &&
          r.shop === x.id &&
          b?.store === x.key &&
          b.source === r.source &&
          r.at === b.at &&
          r.raw &&
          date(r.date) &&
          typeof r.id === "string" &&
          r.id &&
          metrics.every((k) => r[k] === null || Number.isFinite(r[k])) &&
          !keys.has(rowKey(r)) &&
          (!grain.has(d) || grain.get(d) === !!r.plan),
        "备份行无效或重复",
      );
      keys.add(rowKey(r));
      grain.set(d, !!r.plan);
    }
    for (const m of s.maps)
      check(stores.has(m.store) && typeof m.code === "string" && typeof m.id === "string", "映射异常");
    return s;
  }
  return {
    adapters,
    metrics,
    key,
    check,
    date,
    number,
    batch,
    merge,
    match,
    totals,
    ratio,
    sum,
    empty,
    validate,
  };
}

function startPromo() {
  const P = promoEngine(),
    root = $("promo"),
    ext = !!globalThis.chrome?.runtime?.id;
  const { check, key, sum, ratio, totals, adapters } = P;
  const shift = (d, n) => new Date(Date.parse(d) + 86400000 * n).toISOString().slice(0, 10);
  const yesterday = () => new Date(Date.now() - 16 * 3600000).toISOString().slice(0, 10);
  const fmt = (n) => (Number.isFinite(n) ? n.toFixed(2) : "—"),
    pct = (n) => (Number.isFinite(n) ? fmt(n * 100) + "%" : "—");
  const btn = (a, label, primary = false) =>
    '<button class="btn ' +
    (primary ? "primary" : "") +
    '" data-pro="' +
    esc(a) +
    '">' +
    esc(label) +
    "</button>";
  const select = (id, pairs, value) =>
    '<select id="' +
    id +
    '">' +
    pairs
      .map(
        ([k, v]) =>
          '<option value="' +
          esc(k) +
          '" ' +
          (String(k) === String(value) ? "selected" : "") +
          ">" +
          esc(v) +
          "</option>",
      )
      .join("") +
    "</select>";
  const platforms = Object.entries(adapters).map(([k, a]) => [k, a.label]);
  let db,
    state = P.empty(),
    screen = "home",
    platform = "",
    store = "",
    period = 7,
    draft = null,
    notice = "",
    actions = [],
    busy = false;
  const act = (fn, label) => btn("act" + (actions.push(fn) - 1), label);
  const channel = new BroadcastChannel("ledger-promo-v1");
  function transaction(next) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("ledger", next ? "readwrite" : "readonly"),
        os = tx.objectStore("ledger"),
        request = os.get("active");
      let current,
        conflict = false;
      request.onsuccess = () => {
        current = request.result || P.empty();
        if (next) {
          if (current.revision !== state.revision) {
            conflict = true;
            tx.abort();
            return;
          }
          current = { ...next, revision: current.revision + 1 };
          os.put(current, "active");
        }
      };
      tx.oncomplete = () => resolve(current);
      tx.onabort = () =>
        reject(Error(conflict ? "另一个页面已更新，请刷新后重新预览" : "保存失败，上一批仍有效"));
    });
  }
  async function save(next, msg) {
    P.validate(next);
    state = await transaction(next);
    draft = null;
    notice = msg;
    channel.postMessage(state.revision);
    draw();
  }
  function problem(e) {
    notice = e.message || String(e);
    const el = $("prNotice");
    if (el) el.textContent = notice;
    else root.textContent = notice;
    window.__board.toast(notice, { kind: "warn" });
  }
  function scoped() {
    return state.shops.filter((s) => (!platform || s.platform === platform) && (!store || s.key === store));
  }
  function erpRows(s) {
    const rows = ROWS.filter((r) => r.店铺名称 === s.erp);
    const ids = new Set(rows.map((r) => r.店铺编码).filter(Boolean));
    if (ids.size > 1 || (s.erpId && ids.size && !ids.has(s.erpId))) return [];
    return rows;
  }
  const directory = (s) => P.match(state, s, erpRows(s));
  const between = (rows, start, end) => rows.filter((r) => r.date >= start && r.date <= end);
  function erpValue(v) {
    try {
      return P.number(v);
    } catch {
      return null;
    }
  }
  function erpData(rows) {
    return rows.map((r) => ({
      date: P.date(r.日期),
      code: r.店铺款式编码,
      profit: erpValue(r["利润-经营利润"]),
      fee: erpValue(r["利润-其中：推广费"]),
      amount: erpValue(r[SALES_COL]),
    }));
  }
  function periodRange() {
    const end = yesterday();
    return { end, start: shift(end, 1 - period), prev: shift(end, 1 - 2 * period) };
  }
  function group(rows, field) {
    const map = new Map();
    for (const row of rows) {
      const k = row[field];
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(row);
    }
    return map;
  }
  function summary(s) {
    const { start, end, prev } = periodRange(),
      erp = erpData(erpRows(s)),
      { items } = directory(s),
      all = items.flatMap((i) => i.rows),
      rows = between(all, start, end),
      ledger = between(erp, start, end),
      matched = between(
        items.filter((i) => i.code).flatMap((i) => i.rows),
        start,
        end,
      ),
      cost = sum(rows, "cost"),
      fee = sum(ledger, "fee"),
      profit = sum(ledger, "profit");
    const days = (r) => new Set(r.map((x) => x.date)).size;
    const latest = (r) =>
      r
        .map((x) => x.date)
        .sort()
        .at(-1) || "";
    const delta = cost != null && fee != null ? cost - fee : null,
      limit = fee == null ? null : Math.max(5, Math.abs(fee) * 0.03),
      missing = days(rows) < period || days(ledger) < period;
    const pending = items.filter((i) => !i.code),
      links = [],
      alerts = [];
    const byCode = group(erp, "code"),
      promos = group(
        items.filter((i) => i.code),
        "code",
      );
    for (const code of new Set([...byCode.keys(), ...promos.keys()])) {
      if (!code) continue;
      const data = byCode.get(code) || [],
        ads = (promos.get(code) || []).flatMap((i) => i.rows),
        cur = between(data, start, end),
        before = between(data, prev, shift(start, -1)),
        a = between(ads, start, end),
        b = between(ads, prev, shift(start, -1));
      if (!cur.length && !a.length) continue;
      const now = totals(a),
        last = totals(b),
        net = sum(cur, "profit"),
        prior = sum(before, "profit");
      links.push({ code, net, cost: now.cost });
      const alert = (rank, msg) => alerts.push({ rank, msg: code + " · " + msg, code });
      if (
        days(cur) === period &&
        days(before) === period &&
        net != null &&
        net < 0 &&
        prior != null &&
        net < prior
      )
        alert(100 + prior - net, "亏损扩大 " + fmt(prior - net) + " 元");
      if (days(a) === period && days(b) === period) {
        if (last.cost > 0 && now.cost >= last.cost * 1.5)
          alert(80, "消耗突增 " + pct(now.cost / last.cost - 1));
        for (const [k, label] of [
          ["ctr", "点击率"],
          ["cvr", "转化率"],
        ])
          if (last[k] > 0 && now[k] != null && now[k] <= last[k] * 0.7)
            alert(65, label + "下降 " + pct(1 - now[k] / last[k]));
      }
    }
    const fresh = latest(all),
      erpAt = latest(erp);
    if (fresh < end || erpAt < end) alerts.push({ rank: 60, msg: "数据过期或缺失 · 核查导入" });
    if (pending.length) alerts.push({ rank: 50, msg: pending.length + " 个待确认商品", pending: true });
    if (!missing && delta != null && Math.abs(delta) > limit)
      alerts.push({ rank: 90, msg: "费用差额 " + fmt(delta) + " 元，超过 " + fmt(limit) + " 元" });
    return {
      s,
      rows,
      profit,
      fee,
      cost,
      delta,
      limit,
      missing,
      pending: pending.length,
      loss: ledger.length && profit != null ? links.filter((l) => l.net != null && l.net < 0).length : null,
      coverage: ratio(matched.length ? sum(matched, "cost") : 0, cost),
      fresh,
      erpAt,
      links,
      alerts,
    };
  }
  function go(page, s) {
    screen = page;
    if (s) {
      store = s.key;
      platform = s.platform;
    }
    draft = null;
    notice = "";
    draw();
    root.scrollTop = 0;
  }
  const box = (title, content) => "<section><h3>" + esc(title) + "</h3>" + content + "</section>";
  const line = (content) => '<div class="prLine">' + content + "</div>";
  function home() {
    const stats = scoped().map(summary),
      { start, end } = periodRange();
    if (!stats.length)
      return box(
        "开始核对推广与利润",
        "先用顶栏导入聚水潭利润表，再绑定店铺并导入逐日推广报表。" + btn("import", "绑定第一家店", true),
      );
    let html = box(
      start + " 至 " + end + " · 已入库数据",
      line(
        [
          "消耗 ¥" + fmt(sum(stats, "cost")),
          "经营净利润 ¥" + fmt(sum(stats, "profit")),
          "亏损链接 " + (sum(stats, "loss") ?? "—"),
        ]
          .map((t) => "<strong>" + t + "</strong>")
          .join(""),
      ) +
        line(
          platforms
            .filter(([k]) => stats.some((x) => x.s.platform === k))
            .map(
              ([k, name]) =>
                "<span>" +
                name +
                " · 平台归因 ROAS " +
                fmt(totals(stats.filter((x) => x.s.platform === k).flatMap((x) => x.rows)).roas) +
                "</span>",
            )
            .join(""),
        ) +
        "<small>聚水潭 · " +
        esc(tableMetaGet()?.basis || "归期待核对") +
        "　缺失显示 —，缺日按已有日期计。平台消耗仅用于诊断。</small>",
    );
    html +=
      '<div class="prCards">' +
      stats
        .map((x) =>
          box(
            adapters[x.s.platform].label + " / " + x.s.name,
            line("消耗 ¥" + fmt(x.cost) + "　利润 ¥" + fmt(x.profit)) +
              line("亏损 " + (x.loss ?? "—") + " 条　待确认 " + x.pending + "　消耗匹配 " + pct(x.coverage)) +
              '<p class="' +
              (x.missing ? "prWarn" : "") +
              '">推广至 ' +
              (x.fresh || "未导入") +
              " · ERP 至 " +
              (x.erpAt || "未导入") +
              (x.missing ? " · 期间缺日" : "") +
              "</p>" +
              act(() => go("shop", x.s), "查看店铺明细"),
          ),
        )
        .join("") +
      "</div>";
    const alerts = stats
      .flatMap((x) => x.alerts.map((a) => ({ ...a, s: x.s })))
      .sort((a, b) => b.rank - a.rank);
    html += box(
      "异常榜 · " + alerts.length,
      alerts
        .map((a) =>
          line(
            esc(a.s.name) +
              "　" +
              esc(a.msg) +
              act(() => (a.code ? open(a.s, a.code) : go(a.pending ? "pending" : "shop", a.s)), "查看"),
          ),
        )
        .join("") || "当前范围暂无命中",
    );
    html +=
      "<small>对比前一等长完整周期。消耗上涨 ≥50%，点击率或转化率下降 ≥30%。费用差额超过 5 元与 ERP 推广费绝对值 3% 中的较大值才提示，缺日暂停对账报警。</small>";
    if (screen === "shop" && stats.length === 1) {
      const x = stats[0],
        k = key(x.s.key, start, end);
      html +=
        box(
          "费用核对 · " + x.s.name,
          line(
            "平台 " +
              fmt(x.cost) +
              " − ERP " +
              fmt(x.fee) +
              " = " +
              fmt(x.delta) +
              " 元　" +
              (x.missing ? "缺日待补" : "容忍 ±" + fmt(x.limit)),
          ) +
            line(
              select(
                "prCause",
                ["待核对", "导出范围", "退款", "归期", "缺日", "其他"].map((v) => [v, v]),
                state.notes.find((n) => n.key === k)?.cause,
              ) +
                act(
                  () =>
                    save(
                      {
                        ...state,
                        notes: [
                          ...state.notes.filter((n) => n.key !== k),
                          { key: k, cause: $("prCause").value },
                        ],
                      },
                      "差异原因已保存",
                    ),
                  "记录原因",
                ),
            ),
        ) +
        box(
          "店铺链接 · 按利润排序",
          x.links
            .sort((a, b) => (a.net ?? Infinity) - (b.net ?? Infinity))
            .map((l) =>
              line(act(() => open(x.s, l.code), l.code) + "消耗 " + fmt(l.cost) + "　经营利润 " + fmt(l.net)),
            )
            .join("") || "暂无匹配明细",
        ) +
        btn("pending", "核对商品");
    }
    return html;
  }
  function open(s, c) {
    window.__board.openLink(c, { shops: [s.erp] });
  }
  function pending() {
    return (
      scoped()
        .map((s) => {
          const { items, codes } = directory(s);
          return box(
            s.name + " · " + items.filter((i) => !i.code).length + " 待确认",
            items
              .sort((a, b) => Number(!!a.code) - Number(!!b.code))
              .map((i) => {
                const id = "prMap" + actions.length;
                const options = [...codes]
                  .sort(([a], [b]) => Number(i.hits.has(b)) - Number(i.hits.has(a)))
                  .map(([c, t]) => [c, c + " · " + (t || "")]);
                return line(
                  esc(i.id + " " + i.title) +
                    " · " +
                    (i.code ? (i.manual ? "人工" : "编码匹配") : "待确认") +
                    select(id, [["", "选择 ERP 款式"], ...options], i.code) +
                    act(() => {
                      const code = $(id).value;
                      check(codes.has(code), "请选择款式");
                      return save(
                        {
                          ...state,
                          maps: [...state.maps, { store: s.key, id: i.id, code, at: new Date().toISOString() }],
                        },
                        "映射已保存",
                      );
                    }, "确认"),
                );
              })
              .join("") || "暂无推广商品",
          );
        })
        .join("") || "请先绑定店铺"
    );
  }
  function imports() {
    const shops = [...new Set(ROWS.map((r) => r.店铺名称).filter(Boolean))];
    return (
      (ext ? box("采集适配助手",line(
        select("guidePlatform", platforms, platform || platforms[0][0])+
        '<input type="url" id="guideUrl" placeholder="粘贴已打开的推广报表网址" style="flex:1;min-width:200px">'+
        btn("guide","打开适配助手",true)+btn("guideExport","下载适配包")
      )+'<small>仅需一个该站点的报表标签页。打开助手 → 开始识别 → 选择日期并等待列表刷新 → 保存到本机。拼多多请选单日，翻页、导出按页面实际提供的入口操作。每个平台保存最近一次结果。</small><div id="guideStatus" role="status"></div>') : "") +
      box(
        "店铺登记",
        line(
          select("prPlatform", platforms, platform || platforms[0][0]) +
            '<input id="prName" placeholder="平台店铺名"><input id="prId" placeholder="平台店铺 ID"><input id="prAccount" placeholder="账号标识（自定别名）">' +
            select("prERP", [["", "选择聚水潭店铺"], ...shops.map((s) => [s, s])], "") +
            btn("bind", "确认绑定"),
        ) +
          state.shops
            .map((s) =>
              line(
                esc(adapters[s.platform].label + " / " + s.name + " · " + s.id + " → " + s.erp) +
                  act(() => go("import", s), "选用"),
              ),
            )
            .join(""),
      ) +
      box(
        "逐日商品推广报表 · 平台归因",
        line(
          '<input type="file" id="prFile" accept=".csv,.xlsx,.tsv,.json">' +
            select(
              "prUnit",
              [
                ["", "按列名单位"],
                ["元", "金额为元"],
                ["分", "金额为分"],
              ],
              "",
            ) +
            '<label><input type="checkbox" id="prFull"> 完整修订（覆盖预览期间同来源同粒度）</label>',
        ) +
          '<textarea id="prText" placeholder="或粘贴 CSV / Excel 表格，首行列名。平台、店铺ID、日期、商品ID、消耗（元）、归因成交额（元）、成交笔数、展现、点击、点击率、点击单价（元）、转化率、收藏、加购、计划ID"></textarea>' +
          line(
            btn("preview", "预览差异", true) +
              btn("template", "下载空模板") +
              "手动导入请在顶部选定一家店。无身份列的文件需自行核对。",
          ) +
          '<div id="prPreview"></div>',
      ) +
      box(
        "同步状态",
        platforms
          .map(([, n]) => line(n + " · 页面接口未接通，登录店铺与域名待验证 · 支持文件或粘贴"))
          .join("") +
          (ext
            ? line(
                '<input id="prUrl" type="url" placeholder="当前推广页 HTTPS 地址">'+btn("connect","连接登记平台的页面")+btn("disconnect","解除该平台页面连接")+
                btn("folder", "授权推广下载专用目录") +
                  btn("scan", "检查最新报表") + btn("daily","切换每日 9 点检查") +
                  btn("push", "发送逐日摘要至本机 Agent"),
              ) +
              "<small>先选登记平台并连接唯一登录页。若页面只显示店名，在适配助手标记完整店名并保存。看板打开时监听推广下载。自动导入仅限带平台、店铺ID、日期和显式单位的新日期文件。重叠需预览。请使用独立目录。</small>"
            : "单文件版请手动导入。") +
          line(
            btn("backup", "导出推广备份") +
              '恢复 <input id="prRestore" type="file" accept=".json">' +
              btn("restore", "校验并恢复"),
          ),
      ) +
      box(
        "生效批次 · 最近 20 次",
        state.batches
          .slice(-20)
          .reverse()
          .map((b) =>
            line(
              esc(
                [
                  state.shops.find((s) => s.key === b.store)?.name,
                  b.from,
                  b.to,
                  b.grain,
                  b.source,
                  new Date(b.at).toLocaleString(),
                  b.count + " 行",
                ].join(" · "),
              ),
            ),
          )
          .join("") || "暂无批次",
      )
    );
  }
  async function guideRecords(){
    const records=await chrome.storage.local.get(platforms.map(([id])=>"guide:"+id));
    return Object.values(records);
  }
  async function guideStatus(){
    const el=$("guideStatus");
    if(!el)return;
    const records=await guideRecords();
    el.textContent=records.map(r=>adapters[r.platform].label+" · "+r.steps.length+" 步 · "+r.tables.length+" 组表头 · "+new Date(r.savedAt).toLocaleString()).join("　");
  }
  function draw() {
    actions = [];
    const available = state.shops.filter((s) => !platform || s.platform === platform);
    root.innerHTML =
      '<div class="prHead">' +
      line(
        select("prSite", [["", "全部平台"], ...platforms], platform) +
          select(
            "prStore",
            [["", "全部店铺"], ...available.map((s) => [s.key, s.name + " · " + s.id])],
            store,
          ) +
          select(
            "prDays",
            [
              [1, "昨日"],
              [7, "近 7 天"],
              [30, "近 30 天"],
            ],
            period,
          ) +
          btn("home", "总预览", screen === "home") +
          btn("import", "导入 / 同步状态", screen === "import") +
          btn("pending", "待确认商品", screen === "pending"),
      ) +
      '<div role="status" id="prNotice">' +
      esc(notice) +
      "</div></div>" +
      (screen === "import" ? imports() : screen === "pending" ? pending() : home());
    if(ext&&screen==="import")guideStatus();
    if (screen === "shop")
      root
        .querySelectorAll("section")
        [root.querySelectorAll("section").length - 2]?.scrollIntoView({ block: "start" });
  }
  function download(name, body) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([body]));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  }
  const template =
    "平台,店铺ID,日期,商品ID,商品名称,消耗（元）,归因成交额（元）,成交笔数,展现,点击,点击率,点击单价（元）,转化率,收藏,加购,计划ID";
  async function parse(file, paste) {
    let data,
      txt = paste;
    if (file) {
      const buf = await file.arrayBuffer();
      if (new Uint8Array(buf)[0] === 80 && new Uint8Array(buf)[1] === 75) {
        const sheets = await impReadXlsx(buf);
        check(sheets.length === 1, "请选择单工作表 XLSX");
        data = sheets[0].rows;
      } else {
        txt = new TextDecoder().decode(buf);
        if (txt.includes("�")) txt = new TextDecoder("gb18030").decode(buf);
      }
    }
    if (!data) {
      check(txt.trim(), "请选择文件或粘贴");
      if (/^[\[{]/.test(txt.trim())) {
        const j = JSON.parse(txt);
        const rows = j.promo || j;
        check(Array.isArray(rows), "需要逐行 JSON 数组");
        return rows;
      }
      data = txt.split("\n")[0].includes("\t")
        ? txt
            .trimEnd()
            .split(/\r?\n/)
            .map((r) => r.split("\t"))
        : parseCSV(txt);
    }
    const headers = data.shift().map((x) => String(x).trim());
    check(headers.every(Boolean) && new Set(headers).size === headers.length, "请清除空白或重复表头");
    return data
      .filter((r) => r.some((x) => String(x ?? "").trim()))
      .map((r) => {
        check(r.length <= headers.length, "多余列，请检查分隔符");
        return Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""]));
      });
  }
  async function commit() {
    check(draft && draft.rev === state.revision, "请重新预览");
    const { b, d } = draft;
    const { rows, ...meta } = b;
    await save(
      { ...state, rows: d.rows, batches: [...state.batches, { ...meta, count: rows.length }] },
      "已生效 " + rows.length + " 行 · " + b.from + " 至 " + b.to,
    );
  }
  function resolvePromoShop(site,identity){
    const shops=state.shops.filter(s=>s.platform===site);
    const byId=shops.find(s=>s.id===identity.id);
    if(!identity.name)return byId;
    const matches=shops.filter(s=>s.name.trim()===identity.name.trim());
    if(identity.id){
      check(!matches.length||matches.includes(byId),'页面店名和编号指向不同店铺，已停止');
      return byId;
    }
    check(matches.length<=1,'同平台有重名店铺，请显示店铺编号再同步');
    return matches[0];
  }
  async function preview(file, auto = false) {
    if(auto)check(!draft,"已有暂存报表，请先确认或取消");
    draft = null;
    const input = await parse(file, auto ? "" : $("prText").value);
    if(auto)check(file.lastModified>Date.now()-86400000,"报表超过 24 小时，请手动预览");
    let shop = state.shops.find((s) => s.key === store);
    if (auto) {
      const first = input[0] || {},
        site = first.平台 || first.platform,
        id = first.店铺ID || first.shopId;
      const found = state.shops.find((s) => adapters[s.platform].names.includes(site) && s.id === id);
      check(found, "下载报表缺平台或店铺 ID，或店铺未登记，请手动核对");
      check(
        (!shop || shop.key === found.key) && (!platform || platform === found.platform),
        "下载店铺与筛选不符，已阻止",
      );
      shop = found;
      const verified=await chrome.runtime.sendMessage({type:"promo:verify",platform:found.platform,shop:found.id});
      check(verified?.ok,verified?.msg||"未核实当前登录店铺");
      check(resolvePromoShop(found.platform,verified)===found,"当前店铺与下载报表不一致");
    }
    const b = P.batch(
      shop,
      input,
      auto ? "" : $("prUnit").value,
      file ? "导出文件" : "手动粘贴",
      !auto && $("prFull").checked,
      auto,
    );
    const d = P.merge(state, b);
    if (!d.added && !d.changed && !d.removed) {
      notice = "文件内容已生效，无需重复导入";
      $("prNotice").textContent = notice;
      return;
    }
    const before = state.rows.filter((r) => r.store === shop.key && r.date >= b.from && r.date <= b.to),
      after = d.rows.filter((r) => r.store === shop.key && r.date >= b.from && r.date <= b.to);
    if (auto) check(!before.length, "下载期间已有数据，请手动预览差异");
    draft = { rev: state.revision, b, d };
    if (auto) return commit();
    $("prPreview").innerHTML = box(
      "暂存 · " + shop.name + " / " + shop.id + " · " + b.grain,
      b.from +
        " 至 " +
        b.to +
        "　新增 " +
        d.added +
        "　修改 " +
        d.changed +
        "　移除 " +
        d.removed +
        "　消耗 ¥" +
        fmt(sum(before, "cost")) +
        " → ¥" +
        fmt(sum(after, "cost")) +
        line(btn("apply", "已核实店铺与范围，确认生效", true) + btn("import", "取消")),
    );
  }
  let folder;
  async function scan(name) {
    check(folder, "请先授权推广下载专用目录");
    check((await folder.queryPermission()) === "granted", "请重新授权目录");
    let newest;
    for await (const entry of folder.values()) {
      if (entry.kind !== "file" || !/[.](xlsx|csv|tsv)$/i.test(entry.name) || (name && entry.name !== name))
        continue;
      const file = await entry.getFile();
      if (!newest || file.lastModified > newest.lastModified) newest = file;
    }
    check(newest, "目录未找到对应文件，请手动选择");
    await preview(newest, true);
  }
  async function push() {
    const rows = [];
    for (const s of state.shops) {
      const { items } = directory(s);
      for (const i of items) {
        for (const [date, groupRows] of group(i.rows, "date"))
          rows.push({ date, platform: s.platform, shop: s.id, id: i.id, code: i.code, ...totals(groupRows) });
      }
    }
    const result = await chrome.runtime.sendMessage({ type: "promo:summary", rows });
    check(result?.ok, result?.msg || result?.error || "请检查本机服务");
    $("prNotice").textContent = "已发送 " + rows.length + " 条逐日摘要";
  }
  const value = (id) => $(id).value.trim();
  async function action(a) {
    if (a.startsWith("act")) return actions[Number(a.slice(3))]();
    if (["home", "pending", "import"].includes(a)) return go(a);
    if(a==="guide"){
      const url=new URL(value("guideUrl"));
      check(url.protocol==="https:","请粘贴 HTTPS 推广页地址");
      const site=value("guidePlatform");
      check(await chrome.permissions.request({origins:[url.origin+"/*"]}),"站点未授权");
      const result=await chrome.runtime.sendMessage({type:"guide:open",origin:url.origin,platform:site});
      check(result?.ok,result?.msg||"打开失败");
      $("guideUrl").value=url.origin;
      $("guideStatus").textContent="助手已在报表页面打开";
      return;
    }
    if(a==="guideExport"){
      const records=await guideRecords();
      check(records.length,"还没有保存的适配记录");
      download("推广适配包-"+Date.now()+".json",JSON.stringify({format:"ad-ledger-guide-1",records},null,2));
      return;
    }
    if(a==="disconnect"){
      const {promoSites={}}=await chrome.storage.local.get("promoSites");
      for(const origin of Object.keys(promoSites)){
        if(promoSites[origin]!==value("prPlatform"))continue;
        const id="promo-"+origin.replace(/[^a-z0-9]/gi,"-");
        await chrome.scripting.unregisterContentScripts({ids:[id]}).catch(()=>{});
        delete promoSites[origin];
      }
      await chrome.storage.local.set({promoSites});
      $("prNotice").textContent="已解除页面连接，刷新后台页面移除按钮。可在扩展设置中撤销站点权限";
      return;
    }
    if(a==="connect"){
      const url=new URL(value("prUrl"));
      const site=value("prPlatform");
      check(url.protocol==="https:","只支持 HTTPS 登录页");
      check(await chrome.permissions.request({origins:[url.origin+"/*"]}),"站点未授权");
      const res=await chrome.runtime.sendMessage({type:"promo:register",url:url.origin,platform:site});
      check(res?.ok,res?.msg||"页面未接通");
      const found=resolvePromoShop(site,res);
      if(found){check(!store||store===found.key,"登录店铺与选择不一致");go("import",found);$("prNotice").textContent="已识别 "+found.name;return}
      if(!res.id){
        $("prName").value=res.name;
        $("prId").value="";
        $("prId").focus();
        $("prNotice").textContent="已读取店名，请填写对应平台店铺 ID 并核实 ERP 绑定";
        return;
      }
      $("prId").value=res.id;
      $("prName").focus();
      $("prNotice").textContent="新店铺 · 已填入 ID，请补齐登记信息并确认绑定";
      return;
    }
    if(a==="daily"){
      if(await chrome.alarms.get("promo-daily")){
        await chrome.alarms.clear("promo-daily");
        $("prNotice").textContent="每日检查已关闭";
      }else{
        check(folder,"请先授权专用目录");
        await chrome.alarms.create("promo-daily",{periodInMinutes:15});
        $("prNotice").textContent="已启用 · 需本机服务及看板打开。每日北京时间 9 点后检查最新文件一次";
      }
      return;
    }
    if (a === "bind") {
      const s = {
        name: value("prName"),
        id: value("prId"),
        account: value("prAccount"),
        platform: value("prPlatform"),
        erp: value("prERP"),
      };
      check(Object.values(s).every(Boolean), "请填写全部登记信息并选择 ERP 店铺");
      s.key = key(s.platform, s.id);
      const erp = erpRows(s);
      check(erp.length, "ERP 同名店铺编码冲突");
      s.erpId = erp.find((r) => r.店铺编码)?.店铺编码 || "";
      check(
        !state.shops.some((x) => x.key === s.key || x.erp === s.erp || (s.erpId && s.erpId === x.erpId)),
        "该平台店铺或 ERP 店铺已绑定",
      );
      await save({ ...state, shops: [...state.shops, s] }, "绑定成功");
      return go("import", s);
    }
    if (a === "preview") return preview($("prFile").files[0]);
    if(a==="apply"){
      if(ext&&draft){const shop=state.shops.find(s=>s.key===draft.b.store);
        const sites=(await chrome.storage.local.get("promoSites")).promoSites||{};
        if(Object.values(sites).includes(shop.platform)){
          const result=await chrome.runtime.sendMessage({type:"promo:verify",platform:shop.platform,shop:shop.id});
          check(result?.ok,result?.msg||"请核实当前店铺");
          check(resolvePromoShop(shop.platform,result)===shop,"当前店铺与暂存报表不一致");
        }
      }
      return commit();
    }
    if (a === "template") return download("推广空模板.csv", "\uFEFF" + template + "\n");
    if (a === "backup") return download("推广备份-" + Date.now() + ".json", JSON.stringify(state));
    if (a === "restore") {
      const file = $("prRestore").files[0];
      check(file, "请选择推广备份");
      const next = P.validate(JSON.parse(await file.text()));
      if (
        confirm(
          "恢复 " +
            next.shops.length +
            " 家店 " +
            next.rows.length +
            " 行，将替换当前推广库并自动下载原库备份，确认恢复？",
        )
      ) {
        download("恢复前推广备份.json", JSON.stringify(state));
        await save(next, "已恢复");
        go("home");
        store = platform = "";
        draw();
      }
      return;
    }
    if (a === "folder") {
      folder = await showDirectoryPicker({ mode: "read" });
      const tx = db.transaction("ledger", "readwrite");
      tx.objectStore("ledger").put(folder, "folder");
      $("prNotice").textContent = "已授权目录 · " + folder.name;
      return;
    }
    if (a === "scan") return scan();
    if (a === "push") return push();
  }
  async function run(fn) {
    if (busy) return problem(Error("正在处理上一项，请稍后手动检查"));
    busy = true;
    root.inert = true;
    try {
      await fn();
    } catch (e) {
      problem(e);
    } finally {
      busy = false;
      root.inert = false;
    }
  }
  root.onclick = (e) => {
    const a = e.target.closest("[data-pro]")?.dataset.pro;
    if (a) run(() => action(a));
  };
  root.oninput = () => {
    draft = null;
    if ($("prPreview")) $("prPreview").replaceChildren();
  };
  root.onchange = (e) => {
    const { id, value } = e.target;
    if (id === "prSite") {
      platform = value;
      store = "";
    } else if (id === "prStore") store = value;
    else if (id === "prDays") period = Number(value);
    else return;
    if (screen === "shop" && !store) screen = "home";
    draw();
  };
  function drawer(rows, code) {
    const el = $("prDrawer");
    el.replaceChildren();
    el.classList.add("hidden");
    const names = new Set(rows.map((r) => r.店铺名称));
    if (!code || names.size !== 1) return;
    const s = state.shops.find((x) => names.has(x.erp));
    if (!s) return;
    const ads = directory(s)
      .items.filter((i) => i.code === code)
      .flatMap((i) => i.rows);
    const { start, end } = periodRange(),
      current = between(ads, start, end),
      data = between(erpData(erpRows(s).filter((r) => r.店铺款式编码 === code)), start, end);
    const args = ["amount", "fee", "profit"].map((k) => sum(data, k));
    const t = totals(current),
      labels = {
        cost: "消耗",
        gmv: "归因成交额",
        roas: "ROAS",
        orders: "成交笔数",
        views: "展现",
        clicks: "点击",
        ctr: "点击率",
        cpc: "点击单价",
        cvr: "转化率",
        favorites: "收藏",
        cart: "加购",
      };
    const daily = [...group(current, "date")].map(([date, r]) => ({ 日期: date, ...totals(r) }));
    el.classList.remove("hidden");
    el.innerHTML =
      "<details><summary>推广表现 · " +
      adapters[s.platform].label +
      " · " +
      start +
      " 至 " +
      end +
      "　消耗 " +
      fmt(t.cost) +
      "　归因 ROAS " +
      fmt(t.roas) +
      "　平衡投产 " +
      fmt(args.includes(null) ? null : calcRoi(...args)) +
      "</summary>" +
      line(
        Object.entries(labels)
          .map(
            ([k, label]) =>
              "<span>" + label + " " + (["ctr", "cvr"].includes(k) ? pct(t[k]) : fmt(t[k])) + "</span>",
          )
          .join(""),
      ) +
      select("prMetric", Object.entries(labels), "cost") +
      '<div id="prTrend"></div></details>';
    const trend = () => {
      const k = $("prMetric").value;
      $("prTrend").innerHTML = lfFieldChart(
        daily.map((r) => ({
          日期: r.日期,
          [labels[k]]: r[k] == null ? "" : ["ctr", "cvr"].includes(k) ? pct(r[k]) : r[k],
        })),
        labels[k],
      );
    };
    $("prMetric").onchange = trend;
    trend();
  }
  if(ext)chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==="local"&&Object.keys(changes).some(k=>k.startsWith("guide:")))guideStatus();
  });
  window.__promo = { drawer, draw };
  const request = indexedDB.open("adledger_promotion_v1", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("ledger");
  request.onerror = () => problem(request.error);
  request.onsuccess = async () => {
    try {
      db = request.result;
      state = P.validate(await transaction());
      draw();
      const handle = db.transaction("ledger").objectStore("ledger").get("folder");
      handle.onsuccess = () => (folder = handle.result);
      channel.onmessage = async () => {
        if (busy || draft) {
          problem(Error("其他页面有更新，请刷新"));
          return;
        }
        state = await transaction();
        draw();
      };
      if (ext)
        chrome.runtime.onMessage.addListener((m,sender,respond) => {
          if(m.type==="promo:daily") {respond({ok:true});run(()=>scan());return}
          if(m.type==="promo:stopped")problem(Error("每日检查已停止，请核对本机服务和看板页面"));
          if (m.type === "promo:download" && folder) run(() => scan(m.name));
          if(m.type!=="promo:table"||sender.tab)return;
          if(busy||draft){respond({ok:false,msg:"请先完成看板中的导入"});return}
          run(async()=>{
            try{
              const shop=resolvePromoShop(m.platform,m);
              check(shop,"请先在看板绑定该店铺");
              check((!store||store===shop.key)&&(!platform||platform===m.platform),"登录店铺与筛选不符");
              const b=P.batch(shop,m.rows,"","页面可见表格",false);
              const d=P.merge(state,b);
              go("import",shop);
              switchView("promo");
              draft={b,d,rev:state.revision};
              $("prPreview").innerHTML=box("页面仅当前页 · "+shop.name,b.from+" 至 "+b.to+" 新增 "+d.added+" 修改 "+d.changed+" 消耗 "+fmt(sum(b.rows,"cost"))+btn("apply","确认当前页生效",true)+btn("import","取消"));
              respond({ok:false,msg:"已暂存，请到看板确认当前页"});
            }catch(e){respond({ok:false,msg:e.message});throw e}
          });
          return true;
        });
      window.addEventListener("board:data-changed", () => {
        if (!busy && !draft) draw();
      });
    } catch (e) {
      problem(e);
    }
  };
  switchView("promo");
}
startPromo();


  /* ================= 以上为 index.html 原内联脚本 ================= */

  /* 事件委托：替代被拆掉的内联 onclick / onerror */
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t || t.nodeType !== 1) return;
    var el = t.closest ? t.closest("[data-act]") : null;
    if (!el) return;
    var act = el.dataset.act;
    if (act === "hideColPop") hideColPop();
    else if (act === "closeDrawer") closeDrawer();
    else if (act === "setCols") setCols(el.dataset.arg);
    else if (act === "hideSelf") el.style.display = "none";
  });

  /* 图片加载失败占位（原 onerror="..."） */
  document.addEventListener("error", function (e) {
    var t = e.target;
    if (!t || t.tagName !== "IMG" || !t.dataset || !t.dataset.imgfail) return;
    var mode = t.dataset.imgfail;
    if (mode === "hide") { t.style.display = "none"; return; }
    var cls = mode === "pw" ? "pw-ph" : "thumb-ph";
    t.outerHTML = '<div class="' + cls + '">无图</div>';
  }, true);

  document.documentElement.dataset.env = "extension";
})();
