/* 只在用户登记并授权的 HTTPS 页面运行，读取可见店铺标识和报表。 */
(() => {
  if (document.getElementById("ledger-promo-sync")) return;
  const button = document.createElement("button");
  button.id = "ledger-promo-sync";
  button.textContent = "同步到看板";
  button.style.cssText =
    "position:fixed;bottom:28px;right:24px;z-index:2147483647;padding:12px 18px;border:none;border-radius:12px;background:#125ab5;color:white;font:600 14px system-ui;cursor:pointer";
  document.body.append(button);
  function identity() {
    const text = document.body.innerText;
    if (/请完成验证|请登录|登录失效|登录已过期|验证码|安全验证|访问受限|操作频繁/.test(text))
      throw Error("登录或验证异常，已停止");
    const ids = new Set(
      [...text.matchAll(/(?:^|\n)\s*店铺\s*ID\s*[:：]\s*([^\s]+)\s*(?=\n|$)/gi)].map((m) => m[1]),
    );
    if (ids.size !== 1) throw Error("无法唯一识别店铺 ID，请手动导入");
    return [...ids][0];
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
    try {
      respond({ id: identity() });
    } catch (e) {
      respond({ error: e.message });
    }
  });
  button.onclick = async () => {
    button.disabled = true;
    button.textContent = "同步中…";
    try {
      const id = identity();
      const rows = readTable();
      const result = await chrome.runtime.sendMessage({ type: "promo:visible", id, rows });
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
