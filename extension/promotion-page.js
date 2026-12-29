/* 只在用户登记并授权的 HTTPS 页面运行，读取可见店铺标识和报表。 */
(() => {
  if (document.getElementById("ledger-promo-sync")) return;
  const button = document.createElement("button");
  button.id = "ledger-promo-sync";
  button.textContent = "同步到看板";
  button.style.cssText =
    "position:fixed;bottom:28px;right:24px;z-index:2147483647;padding:12px 18px;border:none;border-radius:12px;background:#125ab5;color:white;font:600 14px system-ui;cursor:pointer";
  document.body.append(button);
  async function identity() {
    const {promoSites}=await chrome.storage.local.get('promoSites');
    const platform=promoSites?.[location.origin];
    if(!platform)throw Error('请先在看板连接推广页');
    const key='guide:'+platform;
    const guide=(await chrome.storage.local.get(key))[key];
    const text = document.body.innerText;
    if (/请完成验证|请登录|登录失效|登录已过期|验证码|安全验证|访问受限|操作频繁/.test(text))
      throw Error("登录或验证异常，已停止");
    const ids = new Set(
      [...text.matchAll(/(?:^|[\s（(])店铺\s*(?:ID|编号)\s*[:：]\s*([a-z0-9_-]+)(?=$|[\s）),，|])/gi)].map((m) => m[1]),
    );
    if(ids.size>1)throw Error('发现多个店铺编号，请收起切店列表后同步');
    const names=new Set([...text.matchAll(/(?:^|\n)[ \t]*(?:当前店铺|店铺名称|店铺名)[ \t]*[:：][ \t]*([^\n]+)/g)].map(m=>m[1].trim()));
    const mark=guide?.origin===location.origin && guide.steps?.findLast(step=>step.role==='店铺标识'&&step.method==='手动定位');
    if(mark?.selector){
      const nodes=document.querySelectorAll(mark.selector);
      const el=nodes[0];
      if(nodes.length===1 && el.getClientRects().length && !el.closest('table,form,input,textarea,[contenteditable=true]')){
        const lines=el.innerText.trim().split(/\r?\n/).filter(Boolean);
        if(lines.length===1 && !/店铺\s*(ID|编号)/i.test(lines[0]))names.add(lines[0].replace(/^(当前店铺|店铺名称|店铺名)\s*[:：]\s*/,''));
      }
    }
    if(names.size>1)throw Error('店名冲突，请收起切店列表并核实标记');
    const name=[...names][0]||'',id=[...ids][0]||'';
    if(!id&&(!name||name.length>100||/…|\.\.\.|\*\*/.test(name)))throw Error('请在适配助手标记完整店名文字并保存，再同步');
    return {id,name};
  }
  function calendarDate() {
    const dates = new Set();
    for (const input of document.querySelectorAll("input:not([type=password])")) {
      if (!input.getClientRects().length) continue;
      const value = input.value.trim();
      if (!/^\d{4}[-/.年]/.test(value)) continue;
      const pattern = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/g;
      if (value.replace(pattern, "").replace(/[\s至到~～—-]/g, ""))
        throw Error("日期显示不完整，请在日历选单日");
      for (const [, year, month, day] of value.matchAll(pattern))
        dates.add(year + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0"));
    }
    if (dates.size !== 1) throw Error("请在日历选择同一天作为起止日期，等待刷新后同步");
    return [...dates][0];
  }
  function readPdd() {
    if (document.querySelector("[aria-busy=true]")) throw Error("等待报表刷新完成后再同步");
    const reports = [];
    for (const table of document.querySelectorAll("table")) {
      if (!table.offsetWidth || !table.tHead) continue;
      const header = [...table.tHead.rows].find(
        (row) => /花费\s*[（(]元[）)]/.test(row.innerText) && /曝光量|点击量/.test(row.innerText),
      );
      if (!header) continue;
      const seen = new Set();
      const columns = [...header.cells].map((cell, i) => {
        const label = cell.innerText.trim().split("\n")[0].trim();
        const name = !label || seen.has(label) ? "列" + (i + 1) + " " + label : label;
        seen.add(name);
        return name;
      });
      const rows = [...table.tBodies]
        .flatMap((b) => [...b.rows])
        .filter((row) => row.getClientRects().length)
        .map((row) => {
          if (row.cells.length !== columns.length) throw Error("表格列数不一致，已停止");
          const data = Object.fromEntries(columns.map((label, i) => [label, row.cells[i].innerText.trim()]));
          if (!data.商品ID && !data.商品id) {
            const ids = new Set(
              [...row.innerText.matchAll(/(?:商品\s*ID|商品编号)\s*[:：]?\s*([\w-]+)/gi)].map((m) => m[1]),
            );
            if (ids.size !== 1) throw Error("请在表格中显示商品 ID，无法确认商品归属");
            data.商品ID = [...ids][0];
          }
          if (!columns.some((k) => ["日期", "统计日期", "时间", "date"].includes(k)))
            data.日期 = calendarDate();
          return data;
        });
      if (rows.length) reports.push(rows);
    }
    if (!reports.length) return readTable();
    if (reports.some((rows) => JSON.stringify(rows) !== JSON.stringify(reports[0])))
      throw Error("多张推广表内容不同，已停止");
    return reports[0];
  }
  function readTable() {
    const tables = [...document.querySelectorAll("table")].filter(
      (el) => el.offsetWidth && el.tHead && /日期/.test(el.tHead.innerText),
    );
    if (tables.length !== 1) throw Error("未识别唯一日期表，请下载文件");
    const table = tables[0];
    const headers = [...table.tHead.rows[0].cells].map((cell) => cell.innerText.trim());
    if (!headers.every(Boolean) || new Set(headers).size !== headers.length)
      throw Error("表头不明确，请下载文件");
    return [...table.tBodies]
      .flatMap((body) => [...body.rows])
      .filter((row) => row.offsetWidth)
      .map((row) => {
        if (row.cells.length !== headers.length) throw Error("合并单元格，请下载文件");
        return Object.fromEntries(headers.map((h, i) => [h, row.cells[i].innerText.trim()]));
      });
  }
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg.type !== "promo:identify") return;
    identity().then(respond,e=>respond({error:e.message}));
    return true;
  });
  button.onclick = async () => {
    button.disabled = true;
    button.textContent = "同步中…";
    try {
      const current = await identity();
      const { promoSites } = await chrome.storage.local.get("promoSites");
      const pdd = promoSites?.[location.origin] === "pdd";
      const rows = pdd ? readPdd() : readTable();
      if (pdd) {
        button.textContent = "核对刷新后的表格…";
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (JSON.stringify(await identity()) !== JSON.stringify(current) || JSON.stringify(rows) !== JSON.stringify(readPdd()))
          throw Error("日期、店铺或表格仍在变化，请刷新完成后再同步");
      }
      const result = await chrome.runtime.sendMessage({ type: "promo:visible", current, rows });
      button.textContent = result?.ok
        ? "已同步 " + new Date().toTimeString().slice(0, 5)
        : result?.msg || "请打开看板核对";
    } catch (e) {
      button.textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
})();
