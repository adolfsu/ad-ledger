// 仅在用户点开助手的标签页运行。结构路径不含网页 ID、类名、输入值或网址参数。
(() => {
  globalThis.openLedgerGuide = (platform) => {
    if (globalThis.closeLedgerGuide) globalThis.closeLedgerGuide();
    const host = document.createElement("div");
    host.id = "ledger-guide";
    host.style.cssText = "all:initial;position:fixed;right:16px;top:80px;z-index:2147483647";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML =
      "<style>:host{color-scheme:light}article{background:white;color:#1b3042;box-shadow:0 8px 36px #10274240;border:1px solid #ccd9e1;border-radius:16px;padding:16px;width:min(310px,80vw);max-height:74vh;overflow:auto;font:14px/1.6 system-ui}header,footer{display:flex;align-items:center;gap:6px}header b{flex:1}button,select{border:1px solid #bdccd7;background:#fff;color:#203853;padding:6px 9px;border-radius:8px;font:inherit;cursor:pointer}button:hover{background:#edf4fb}button:disabled{opacity:.5;cursor:default}#save{background:#125ab5;color:white}p{margin:10px 0}#status{color:#075a97;font-weight:600}#list{background:#f2f6fa;padding:10px;border-radius:8px;white-space:pre-line}small{display:block;margin-top:8px;color:#476171}section[hidden]{display:none}</style>" +
      '<article><header><b>采集适配助手 · <span id="site"></span></b><button id="fold">收起</button><button id="close" aria-label="关闭并停止">×</button></header>' +
      '<p id="status" role="status">请先打开商品推广报表</p><section><p>开始后依次选昨日、查询、近七天、查询。若有下一页或导出入口，再各点一次。</p>' +
      '<div id="list"></div><p>漏识别时选一项，点「标记」再点对应位置。该次点击仅定位。</p>' +
      '<p><select id="role"></select> <button id="pick">标记</button></p><footer><button id="start">开始识别</button><button id="undo">撤销</button><button id="save">保存到本机</button></footer>' +
      "<small>仅记录报表表头、控件位置和操作类别。刷新或关闭会停止。保存后回看板下载适配包。</small></section></article>";
    document.body.append(host);
    const get = (id) => root.getElementById(id);
    const calendar = platform === "pdd";
    if (calendar)
      root.querySelector("section p").textContent =
        "选昨日，等列表自动刷新。也可打开日历选单日。若有下一页再点一次，最后保存。";
    const labels = ["店铺标识", "日期选择", "昨日", "近七天", "查询", "下一页", "导出", "表头"];
    get("site").textContent = { pdd: "拼多多", dy: "千川", tb: "万相台" }[platform];
    const visibleLabels = calendar ? ["店铺标识", "日期选择", "昨日", "日历选日", "下一页", "表头"] : labels;
    for (const name of visibleLabels) get("role").add(new Option(name, name));
    let active = false,
      picking = "",
      steps = [],
      tables = [],
      timer,
      saving = false,
      startedAt;
    const status = (message) => (get("status").textContent = message);
    const path = (el) => {
      const parts = [];
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        const tag = node.localName;
        if (
          !/^(?:a|span|div|header|nav|main|aside|section|article|form|label|button|input|table|thead|tbody|th|tr|td|ul|li|p|i|svg|select|option|strong|b|small|footer)$/.test(
            tag,
          )
        )
          return "";
        let index = 1;
        for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling)
          if (sib.localName === tag) index++;
        parts.unshift(tag + ":nth-of-type(" + index + ")");
      }
      return parts.length ? "body > " + parts.join(" > ") : "";
    };
    function paint() {
      const found = new Set(steps.map((s) => s.role));
      if (tables.length) found.add("表头");
      get("list").textContent =
        visibleLabels.map((l) => (found.has(l) ? "✓ " : "○ ") + l).join("  ") +
        "\n" +
        steps.length +
        " 步 · " +
        tables.length +
        " 组表头";
      get("start").disabled = active || saving;
      get("start").textContent = startedAt ? "重新识别" : "开始识别";
      get("save").disabled = !active || saving || (!steps.length && !tables.length);
      get("undo").disabled = !active || !steps.length;
      get("pick").disabled = !active;
      get("pick").textContent = picking ? "取消标记" : "标记";
    }
    function stop() {
      active = false;
      picking = "";
      clearInterval(timer);
      document.removeEventListener("click", capture, true);
      paint();
    }
    function blocked() {
      if (
        !/请完成验证|请登录|登录失效|登录已过期|验证码|安全验证|访问受限|操作频繁|滑块验证/.test(
          document.body.innerText,
        )
      )
        return false;
      stop();
      status("登录或验证提示，已停止。处理后重新开始");
      return true;
    }
    function scan() {
      if (!active || blocked()) return;
      const groups = new Set();
      for (const cell of document.querySelectorAll('thead th,thead td,[role="columnheader"]')) {
        if (cell.getClientRects().length) groups.add(cell.parentElement);
      }
      for (const group of groups) {
        if (tables.length >= 15) break;
        const columns = [...group.children].slice(0, 100).map((cell) => {
          const label = cell.innerText?.trim().replace(/\s+/g, " ") || "";
          return /^(?=.{1,32}$)(?=.*(?:商品|日期|时间|交易|金额|点击|转化|曝光|消耗|展现|成交|投产|花费|支付|收藏|加购|订单|推广|广告|计划|费用|店铺|流量|宝贝|ROI|GMV|CPC|CTR|ROAS|CVR))[\u4e00-\u9fa5A-Za-z（）() %／/·0-9_-]+$/i.test(
            label,
          ) && !/[0-9]{4}|[A-Za-z]{12}/.test(label)
            ? label
            : null;
        });
        if (!columns.some(Boolean)) continue;
        const selector = path(group);
        if (
          !tables.some((t) => t.selector === selector && JSON.stringify(t.columns) === JSON.stringify(columns))
        )
          tables.push({ selector, columns });
      }
      if (!steps.some((s) => s.role === "店铺标识")) {
        const nodes = [...document.querySelectorAll("span,div,label,p")].filter(
          (el) =>
            !el.children.length &&
            /^店铺\s*ID\s*[:：]/i.test(el.textContent.trim()) &&
            el.getClientRects().length,
        );
        if (nodes.length === 1) steps.push({ role: "店铺标识", selector: path(nodes[0]), method: "自动定位" });
      }
      paint();
    }
    function capture(e) {
      if (!active || !e.isTrusted || e.target === host) return;
      if (blocked()) return;
      const target = e.target.closest('button,a,[role="button"],[role="option"],input') || e.target;
      if (target.closest("[contenteditable=true],input[type=password]")) return;
      const manual = !!picking;
      if (manual) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      const name = (
        target.getAttribute("aria-label") ||
        target.getAttribute("title") ||
        target.innerText ||
        ""
      ).trim();
      const patterns = [
        /^店铺ID$/i,
        /^(日期|选择日期|时间范围|自定义日期)$/,
        /^(昨日|昨天)$/,
        /^(近|最近)\s*[7七]\s*(天|日)$/,
        /^(查询|搜索|确定|应用|筛选|查看数据)$/,
        /^(下一页|下页|next|›|>)$/i,
        /^(导出|下载)(报表|数据|明细|文件|全部)?$/,
      ];
      let role =
        picking ||
        (target.matches("input[type=date]") ? "日期选择" : labels[patterns.findIndex((p) => p.test(name))]);
      if (calendar && !manual) {
        const calendarCell = target.closest('[role="gridcell"],td,button,span,div');
        if (target.matches("input") && (target.readOnly || /日期|时间/.test(target.placeholder)))
          role = "日期选择";
        if (
          calendarCell &&
          /^(0?[1-9]|[12]\d|3[01])$/.test(name) &&
          target.closest('[role="dialog"],[class*="calendar" i],[class*="picker" i],[role="grid"]') &&
          !target.closest("tbody tr[data-row-key]")
        )
          role = "日历选日";
        if (["查询", "导出"].includes(role)) role = "";
      }
      picking = "";
      if (!role) return;
      const selector = path(manual && role !== "下一页" ? e.target : target);
      if (!selector) {
        status("该控件结构不支持，请标记外层位置");
        paint();
        return;
      }
      if (steps.length >= 80) {
        status("已达 80 步，请保存");
        return;
      }
      if (calendar && manual) steps = steps.filter((step) => step.selector !== selector);
      steps.push({ role, selector, method: manual ? "手动定位" : "点击" });
      status("已记录 · " + role);
      paint();
    }
    get("start").onclick = () => {
      if (blocked()) return;
      active = true;
      startedAt = Date.now();
      steps = [];
      tables = [];
      document.addEventListener("click", capture, true);
      status("识别中 · 请正常操作报表");
      scan();
      timer = setInterval(() => {
        if (Date.now() - startedAt > 600000) {
          stop();
          status("已超过 10 分钟，请重新开始");
          return;
        }
        scan();
      }, 1800);
    };
    get("pick").onclick = () => {
      picking = picking ? "" : get("role").value;
      status(picking ? "请点击页面中的" + picking : "识别中");
      paint();
    };
    get("undo").onclick = () => {
      steps.pop();
      status("已撤销上一步");
      paint();
    };
    get("fold").onclick = () => {
      const section = root.querySelector("section");
      section.hidden = !section.hidden;
      get("fold").textContent = section.hidden ? "展开" : "收起";
    };
    get("save").onclick = async () => {
      scan();
      if (!active || saving) return;
      saving = true;
      stop();
      try {
        const result = await chrome.runtime.sendMessage({
          type: "guide:save",
          platform,
          steps,
          tables,
          startedAt,
        });
        if (!result?.ok) throw Error(result?.msg || "保存失败");
        status("已保存 · 回看板下载适配包");
      } catch (e) {
        status("保存失败 · " + e.message);
        if (host.isConnected && !blocked()) {
          active = true;
          document.addEventListener("click", capture, true);
          timer = setInterval(scan, 1800);
        }
      } finally {
        saving = false;
        paint();
      }
    };
    globalThis.closeLedgerGuide = () => {
      stop();
      host.remove();
      delete globalThis.closeLedgerGuide;
    };
    get("close").onclick = () => globalThis.closeLedgerGuide();
    paint();
  };
})();
