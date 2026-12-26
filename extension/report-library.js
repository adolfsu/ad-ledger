/* 浏览器本机报告库。只在查看报告或比较商品时读取正文。 */
(function () {
  "use strict";
  let opening;
  function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = indexedDB.open("adledger_reports", 2);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('runs', {keyPath:'runId'});
        req.result.createObjectStore('jobs', {keyPath:'id'});
        if(req.result.objectStoreNames.contains('catalog')) return;
        const meta = req.result.createObjectStore("catalog", { keyPath: "key" });
        meta.createIndex("stamp", "stamp");
        req.result.createObjectStore("entries");
      };
      req.onblocked = () => console.warn('请关闭旧版看板后重新打开');
      req.onsuccess = () => {
        req.result.onversionchange=()=>{ req.result.close(); opening=null; };
        resolve(req.result);
      };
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
  function fillMissing(items, byId) {
    return items.map(it => {
      const data = !it.figures && byId.get(window.__reports.linkKey(it.linkId));
      return data ? {...it, figures:data} : it;
    });
  }
  async function addFigures(key, byId) {
    const db = await database();
    return new Promise((resolve,reject) => {
      const tx = db.transaction(["catalog","entries"],"readwrite"), catalog = tx.objectStore("catalog"), entries = tx.objectStore("entries");
      const meta = catalog.get(key), body = entries.get(key);
      let updated;
      body.onsuccess = () => {
        if (!meta.result || !body.result) return;
        const items = fillMissing(body.result, byId);
        const figureCount = items.filter(it => it.figures).length;
        if (figureCount === (meta.result.figureCount || 0)) return;
        updated = {...meta.result, figureCount}; catalog.put(updated); entries.put(items,key);
      };
      tx.oncomplete = () => resolve(updated);
      tx.onabort = () => reject(tx.error || Error("保存经营数据失败"));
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
        // 删除标记需压过旧缓存或远端同步再次提交的同一报告。
        if (old.deleted) { result = {meta:old, changed:false}; return; }
        // 仅补齐同一次诊断缺失的署名、远端编号和原报表依据。重投同一 ID 保留首次的内容与日期。
        const sameTime = old.at === meta.at;
        const addId = sameTime && !old.id && !!meta.id;
        const addBasis = sameTime && !old.fromDate && !!meta.fromDate;
        const addRemote = !old.remoteKey && !!meta.remoteKey;
        const addFigures = sameTime && (meta.figureCount || 0) > (old.figureCount || 0);
        const checked = meta.remoteFiguresChecked && !old.remoteFiguresChecked;
        if (!addId && !addBasis && !addRemote && !addFigures && !checked) { result = {meta:old, changed:false}; return; }
        const next = {...(addBasis ? {...old, ...meta} : old), key:addId ? meta.key : old.key, id:old.id || meta.id,
          stamp:old.stamp, remoteKey:old.remoteKey || meta.remoteKey || "", remoteFiguresChecked:!!(meta.remoteFiguresChecked || old.remoteFiguresChecked), archived:!!old.archived};
        // 同时取到旧缓存和服务原稿时，以服务保存的原始判断还原人工纠偏前的版本。
        const useOriginal = addBasis || (sameTime && addRemote && (meta.fromDate || !old.fromDate));
        if (useOriginal || addId || addFigures) {
          const body = entries.get(old.key);
          body.onsuccess = () => {
            const previous = body.result || [], base = useOriginal ? items : previous, extra = useOriginal ? previous : items;
            const merged = fillMissing(base,new Map(extra.map(it => [window.__reports.linkKey(it.linkId),it.figures])));
            next.count = merged.length; next.figureCount = merged.filter(it => it.figures).length;
            entries.put(merged,next.key); catalog.put(next);
          };
        } else catalog.put(next);
        if (addId && next.key !== old.key) { catalog.delete(old.key); entries.delete(old.key); }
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
  async function remove(key) {
    const db = await database();
    return new Promise((resolve,reject) => {
      const tx = db.transaction(["catalog","entries"],"readwrite");
      const catalog = tx.objectStore("catalog"), entries = tx.objectStore("entries");
      const req = catalog.get(key);
      let removed = false;
      req.onsuccess = () => {
        if (!req.result || req.result.deleted) return;
        // 正文永久删除，最小标记用于阻止桥接服务在下次同步时重新拉回。
        catalog.put({key, remoteKey:req.result.remoteKey || "", deleted:true, deletedAt:Date.now()});
        entries.delete(key);
        removed = true;
      };
      tx.oncomplete = () => resolve(removed);
      tx.onabort = () => reject(tx.error || Error("删除报告失败"));
    });
  }
  async function checkpoint(jobs,run,report){
    const db=await database();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['runs','jobs','catalog','entries'],'readwrite');
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error||Error('任务保存失败'));
      if(run) tx.objectStore('runs').add(run);
      for(const job of jobs){
        const finished=job.status==='完成';
        // 已完成的正文由报告库存储，任务列表只需计数。
        tx.objectStore('jobs').put(finished?{...job,count:job.items.length,items:[],summaries:[]}:job);
        if(finished){
          const runs=tx.objectStore('runs');
          const request=runs.get(job.runId);
          request.onsuccess=()=>{
            const saved=request.result;
            const done=new Set(saved.completed||[]);
            done.add(job.id);
            saved.completed=[...done];
            if(done.size===saved.participants.length){
              // 最后一个模型提交后，仅留下反馈所需的身份与基线。
              const digests=saved.digests.map(({productKey,code,title,shop,ops})=>({productKey,code,title,shop,
                ops:{yesterday:ops.yesterday,periods:{7:ops.periods[7]}}}));
              runs.put({runId:saved.runId,snapshotId:saved.snapshotId,scope:saved.scope,digests});
            }else runs.put(saved);
          };
        }
      }
      if(report){
        const {items,...meta}=report;
        const catalog=tx.objectStore('catalog');
        const old=catalog.get(meta.key);
        old.onsuccess=()=>{
          if(old.result?.deleted) return;
          catalog.put({...meta,archived:!!old.result?.archived});
          tx.objectStore('entries').put(items,meta.key);
        };
      }
    });
  }
  window.__reportLibrary = { list: () => read("catalog", "getAll"), meta: key => read("catalog", "get", key), items: key => read("entries", "get", key), save, archive, remove, addFigures,
    checkpoint, run:id=>read('runs','get',id), job:id=>read('jobs','get',id), jobs:()=>read('jobs','getAll') };
})();
