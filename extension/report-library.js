/* 浏览器本机报告库。只在查看报告或比较商品时读取正文。 */
(function () {
  "use strict";
  let opening;
  function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = indexedDB.open("adledger_reports", 1);
      req.onupgradeneeded = () => {
        const meta = req.result.createObjectStore("catalog", { keyPath: "key" });
        meta.createIndex("stamp", "stamp");
        req.result.createObjectStore("entries");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { opening = null; reject(req.error); };
    });
    return opening;
  }
  async function read(store, method, ...args) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const req = db.transaction(store).objectStore(store)[method](...args);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function save(report) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["catalog", "entries"], "readwrite");
      const catalog = tx.objectStore("catalog"), entries = tx.objectStore("entries");
      let result;
      const byKey = catalog.get(report.key);
      byKey.onsuccess = () => {
        if (byKey.result) return merge(byKey.result);
        const byTime = catalog.index("stamp").getAll(report.stamp);
        byTime.onsuccess = () => {
          const candidates = byTime.result.filter(r => !r.id || !report.id || r.id === report.id);
          merge(candidates.length === 1 ? candidates[0] : null);
        };
      };
      function merge(old) {
        const {items, ...meta} = report;
        if (!old) {
          catalog.add({...meta, archived:false}); entries.add(items, meta.key);
          result = {meta, changed:true}; return;
        }
        // 仅补齐同一次诊断缺失的署名、远端编号和原报表依据。重投同一 ID 保留首次的内容与日期。
        const sameTime = old.at === meta.at;
        const addId = sameTime && !old.id && !!meta.id;
        const addBasis = sameTime && !old.fromDate && !!meta.fromDate;
        const addRemote = !old.remoteKey && !!meta.remoteKey;
        if (!addId && !addBasis && !addRemote) { result = {meta:old, changed:false}; return; }
        const next = {...(addBasis ? {...old, ...meta} : old), key:addId ? meta.key : old.key, id:old.id || meta.id,
          stamp:old.stamp, remoteKey:old.remoteKey || meta.remoteKey || "", archived:!!old.archived};
        // 同时取到旧缓存和服务原稿时，以服务保存的原始判断还原人工纠偏前的版本。
        if (addBasis || (sameTime && addRemote && (meta.fromDate || !old.fromDate))) { entries.put(items, next.key); next.count = items.length; }
        else if (addId) { const body = entries.get(old.key); body.onsuccess = () => entries.put(body.result, next.key); }
        if (addId && next.key !== old.key) { catalog.delete(old.key); entries.delete(old.key); }
        catalog.put(next);
        result = {meta:next, changed:true, replacedKey:addId ? old.key : ""};
      }
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || Error("保存报告失败"));
    });
  }
  async function archive(key, archived) {
    const db = await database();
    return new Promise((resolve,reject) => {
      const tx = db.transaction("catalog","readwrite"), store = tx.objectStore("catalog"), req = store.get(key);
      req.onsuccess = () => { if (req.result) store.put({...req.result, archived}); };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  }
  window.__reportLibrary = { list: () => read("catalog", "getAll"), items: key => read("entries", "get", key), save, archive };
})();
