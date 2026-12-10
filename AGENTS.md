# 项目维护约定

- 主页面为 `index.html`。
- 用户要求：后续修改项目时，适时同步更新版本号，方便区分版本。每次完成并交付一组用户可见的修改时更新一次；同一次任务内的中间修复不逐次递增。
- 页面版本以 `index.html` 中 `#verBadge` 的文字为准。修复、排版和小幅体验调整递增补丁版本（如 v1.4.0 → v1.4.1）；新增功能或较大界面升级递增次版本（如 v1.4.1 → v1.5.0）；不兼容的大版本变更再递增主版本。
- 更新版本时，同步将徽章的 `title` 改为实际交付日期（Asia/Shanghai，YYYY-MM-DD）及简短更新说明，并在 `CHANGELOG.md` 顶部记录本版改动。
- 不要把页面版本号与 JSON 备份中的 `version` 混用。后者是数据格式版本，仅在备份结构或兼容策略需要升级时单独维护。
- 交付前核对版本徽章与更新记录一致，并在回复中告知用户当前版本号。

## 插件（v2.0.0 起）

- `index.html` 仍是唯一源码：功能逻辑、样式只在它里面改；`extension/` 是构建产物。
- 改完 `index.html` 必须执行 `node build/build.js`（Chrome 扩展页禁止内联脚本，构建负责把内联 `<script>` 拆成 `app.js`、把 `onclick`/`onerror` 换成 `data-*` + 事件委托、把 `localStorage` 换成 `store.js` 的 `ST`）。
- 构建脚本带自检：内联脚本、内联事件、`eval`、残留 `localStorage` 任一命中都会报错退出；替换数量对不上也会报错，别绕过。
- `extension/manifest.json` 的 `version` 由构建自动跟随 `#verBadge`，不要手改。
- `extension/bg.js`、`sync.js`、`import.js`、`ai-core.js`、`reports.js`、`report-library.js`、`report-view.js`、`ai.js` 和 `Agent接入说明.md` 为独立维护的插件文件。`build/build.js` 负责按 `store.js → app.js → sync.js → import.js → ai-core.js → reports.js → report-library.js → report-view.js → ai.js` 顺序把脚本写入 `app.html`。`reports.js` 同时供本机服务冻结报告依据与标识来源。发布 Agent 包时须包含 `bridge/reports.js`、`extension/reports.js`、`extension/ai-core.js` 和接入说明。
- 抓取回的文件**不能假定是 xlsx**：`jst.js` 的 `sniff()` 与 `bg.js` 的 `jstSniff()` 必须保持同一套判定（zip→xlsx / OLE→xls / 文本→csv），改一处就要改另一处；导出地址的 content-type 实测是 `application/octet-stream`，不可信。
- `bg.js` 的 `jstPull()` 是「文件取不回来」时的兜底：按 `GetPFSkuV3List` 分页拉数据、用响应里的 `fldHeads[].title` 当表头。它靠「元素里含有多少个列字段」自适应找数据数组，不写死 `list/rows/items` 这些字段名。
- `extension/jst.js` 里的 `JST_VER` 改了要一起改注释里的用法：它只在重复注入时用来判断新旧，实际靠 `removeListener` 替换旧监听，所以改逻辑不必动版本号，但**新增消息类型时必须保证幂等**（重注入后只留一个监听）。
- `extension/jst.js` 是「一键抓取」的接口代理（content script，只跑 `erp321.com` 顶层页）：在页面里发 `pf.erp321.com/WebApi/PF/*` 请求，带上登录 Cookie 并绕开 CORS 限制；`bg.js` 里 `jstShops()` / `jstRun()` 负责开页、编排、下载、落盘，页面侧对应 `jst:*` 消息与 `#jstModal` 面板。**接口条件结构是照抄页面真实请求的（字段顺序也一致），少一个字段后端就可能判非法，改之前先对照 `规划-一键筛选导出.md` 里的取证样本。**
- 报表的「订单时间类型」只由条件里的 `dateFld` 决定：`pay_date`＝支付时间（默认）、`send_date`＝发货时间（与聚水潭开放接口 order 的 `send_date` 同名，比 `deliver_date` 之类可靠）。UI 在 `JST_TIMES` 里增删选项，`jstCond()` 用 `p.timeType` 取值，预设存 `timeType`、无预设时记在 `cfg.lastTime`。改这里**不要**动其它条件字段和顺序。
- 构建脚本里 `localStorage` 调用数断言（`get=11 set=15 del=0`）是防漂移的：新增一处 `localStorage.getItem/setItem` 就要同步改这个数字。
- 诊断工具（`probe.js` / `probe-main.js` 与 `bg.js` 里的 `probe:*` 消息、`storage.session` 暂存）已于 **v3.7.0 移除**，取数只走 `jst.js`。以后要排查聚水潭请求，用 DevTools Network 或临时脚本，不要再往 `extension/` 里放常驻采集脚本。
- 页面里的 `window.__imp = { file, buffer }` 是给 `import.js` 调用的导入入口，改导入逻辑时保持这个签名。
- Excel 解析（`impReadXlsx` 等）在 `index.html` 里，靠浏览器原生 `DecompressionStream` 解 ZIP，不引入第三方库；单文件版同样可用。
- 云同步数据键：`adlog_records_v2` / `adlog_shops_v1` / `adlog_linkimgs_v1` / `plb_prefs_v1` / `adlog_ai_profile_v1`（v3.8.0 起，`syncFormat: 2`，含预设分析方案、个人操盘习惯本与纠偏日志，按条目与墓碑合并，向后兼容旧云端文件）。配置与状态键：`adledger_sync_cfg_v1` / `adledger_sync_meta_v1`；本机敏感/缓存键：`adledger_ai_cfg_v1`（API Key）、`adledger_bridge_cfg_v1`（本地接口令牌）、`adledger_ai_cache_v1`、**绝不纳入云同步**。改同步格式时升 `syncFormat` 并保留向后兼容。
- 调整计划存在 `adlog_plans_v1`（数组，字段与调整记录相同但没有 `time`），**不在云同步键里**，只在 JSON 备份的 `plans` 字段里一起走。计划 → 记录的转换入口是 `planConfirm()`：复制全部字段、`time` 取确认时刻、`id` 新生成、附 `planId` 指回来源计划（同时删掉 `src`）；转换后计划从数组里删除。计划不参与 `recList`，所以台账、有效/无效判定、导出记录都不受它影响。
- 写计划的存储出口**仍然只有一个 `planAdd(data, extra)`**：弹窗里的「＋ 新建计划」、记一笔里的「＋ 加入清单」、以及 AI 诊断/建议单审核里的 `board.addPlanDirect()` 全部走它，否则字段补齐、店铺落库、计数刷新与 `board:plan-added` 通知会漏。`planAdd` 内部用 `planPayload()` 摘掉 `time`，这是「计划不记时间」的唯一实现点。「加入清单」产生的计划带 `src:"rec"`（显示「来自记一笔」），AI 建议单直接写入的计划带 `src:"ai"`（显示「来自 AI 建议」）；`planConfirm()` 必须删掉 `src`，别让来源标记污染记录。
- **看板桥接接口 `window.__board`**（v3.8.0 起）：定义在 `index.html` 调整记录模块闭包末尾，供 `ai.js` 等扩展模块只读访问行数据/记录/计划/工具函数，并复用 `openLink`、`openNewPlan`、`addPlanDirect`、`openMultiPick`、`toast`、`progress`、`showLightbox`。页面通过四个 `CustomEvent` 通知扩展模块：`board:ready`、`board:view`、`board:data-changed`、`board:plan-added`。改主页面重构时不要破坏这些签名和事件名；单文件版不加载 `ai.js`，顶栏 `#tabAi` 默认带 `hidden`，保持对单文件版零影响。
- **AI 诊断分层与纠偏保留**（v3.8.0 起）：`extension/ai-core.js` 保持零 DOM 依赖，同时支持浏览器全局 `window.__aiCore` 与 Node `module.exports` 单元测试；`extension/ai.js` 里本地初筛模式下的人工纠偏同时保存在 `state.localFixes[scopeKey]`，防止 `renderView()` 重算 `localMap` 时把已纠偏卡片冲回原分类。所有 AI / 本地 Agent 提议的规则与习惯修改都必须经过「审核修改建议单」弹窗由用户勾选确认才调用 `core.applyRuleUpdates()` 写入，禁止静默覆盖。
- **本地 Agent 接口服务 `bridge/`**（v3.8.0 起）：`bridge/server.js`（HTTP）与 `bridge/mcp.js`（stdio MCP）均为零依赖 Node 脚本，共享落盘目录 `bridge/data/`（已在 `.gitignore` 忽略，禁止提交真实经营数据）。`bg.js` 的 `normBridgeUrl()` 强制限定 `127.0.0.1` / `localhost` 回环地址，改配置时不要放开到公网域名。
- 「＋ 加入清单」（`#rmToList`）只在 `formMode==="rec" && !editingId` 时显示：编辑已有记录是既成事实，不能退回待办；计划编辑模式下它也必须隐藏，保存计划走 `#rmSave`。
- 计划导出 Excel 是**手写 xlsx**（`plXlsxBytes()` + `plZip()` + `plCrc32()`），不引第三方库：ZIP 用 store 方式（不压缩），6 个部件（`[Content_Types].xml`、`_rels/.rels`、`xl/workbook.xml`、`xl/_rels/workbook.xml.rels`、`xl/styles.xml`、`xl/worksheets/sheet1.xml`）。改样式时 `styles.xml` 的 `cellXfs` 索引要和 `plSheetXml()` 里的 `s=1/2/3` 对齐（1 表头、2 正文、3 斑马纹）。表头列定义在 `PL_COLS`，改表头只改这一处，列宽跟着走。数据行不写 `ht`，交给 Excel 自动行高，否则长文本会被截断。
- 复制链接 ID 统一走全局 `document` 捕获阶段的 `.cpy[data-cpy]` 监听（`copyText`），新增复制入口只要输出 `<span class="cpy" data-cpy="值">⧉</span>`，不要另写 click handler；空值不要输出这个 span。
- 导入的表格：正文在 IndexedDB（`adlog_store` / store `kv` / key `table_v1`，值 `{v,name,at,rows,cols,size,text}`），localStorage 只留小索引 `adlog_tmeta_v1`。启动时 `tableCacheLoad()` 异步恢复，徽章用索引同步渲染，**每次导入整条覆盖**；清除写空索引 + 删 IDB 记录（构建禁止 `removeItem`，所以不要用 `del`）。
- `adlog_table_v1` 是 v2.2.0 的旧键，只保留读一次做迁移（搬进 IDB 后写空串），新代码不要再往里写全文。
- 表格数据**不参与云同步**，也不要在同步合并里加它；改存储层时保证 `tableCacheLoad/Set/Clear` 三个入口的签名不变。
- 插件安装与同步规则见 `插件安装说明.md`。

## 界面约定（v3.5.1 起）

- 插件默认进入明细。`#lossTicker` 展示当前范围的严重亏损链接，数量按钮通过 `openLinkDetails()` 设置明细筛选。`#aiWrap` 用于专业诊断页。`reviewLink()` 负责本地证据和复查，HTTP、MCP、内置 AI 与手工回填共用 `normalizeDiagnosisItems()`。外部诊断返回原快照的 `scopeKey` 供看板自动匹配。
- 历史观察保存在本机 `adledger_review_watch_v1`。核查待办沿用 `planAdd()`，附 `reviewTask` 和 `reviewBaseline`。`planConfirm()` 对核查待办及旧版 `src:"ai"` 计划打开实际调整表单，在保存时生成记录并清除跟进标记。单文件版隐藏 `#tabAi`。

- **字号只用 5 档**：`--fs-xs/sm/md/lg/xl` = 11/12/13/15/20。`<style>` 里已全部变量化，新样式不要再写 `font-size:12.5px` 这种零散值；内联 `style` 里残留的也应逐步收掉。
- **顶栏结构**：`#topbar` 只放标题、来源徽章、视图页签和 `.topacts`（主操作 → `.topsep` → 记录操作 → `.topsep` → `.iconbtn`）。明细页的搜索/排序/显示列/清空筛选在 `#detailTools`（`.detailbar`），**不在 topbar 里**；`paintTopbarMode()` 负责给它加 `hidden`，加新控件不要塞回顶栏。
- **选中态**统一用 `.btn.on`（主色描边 + `--soft` 底）。汇总页时间快捷按钮靠 `dateQuick` + `paintDateQuick()` 维护，手改日期会自动变成 `custom` 并取消选中，别另写一套。
- **提示条**：`toast(msg, opt)`，`opt.kind` 取 `info|ok|warn|err`（左侧色条），`opt.action={label,fn}` 时右侧出现「撤销」并把停留时间延长到 6.5s。删除类操作优先用「先执行 + 撤销」，不要再加 `confirm()`；确实无法撤销的（删计划、删预设）才用 `warn` 直说。
- **投放调整的视觉信号统一用琥珀色** `--amber`：表格 `has-adj` 行、折线图调整标记、字段趋势线都用它，不要用主题蓝。
- **空态** `#emptyState` = 三张 `[data-empty]` 入口卡片 + 拖放区，动作复用 `#fileInput` / `#btnJst`；扩展环境没有一键抓取时 `#emptyJst` 由 `jstBoot()` 隐藏。
- 主题缺省是**浅色**（`:root`），`applyTheme` 的按钮文字只放图标（🌙 / ☀️），判断下一次主题时缺省也按浅色算。
- **明细统计条**（v3.6.1 起）：`.stats` 是 flex 换行容器，卡片顺序固定为 净利润（`.stat-main`）→ 成交金额 → 推广费用 → 利润率 → 数据行数 → 商品成本 → 毛利润。涨跌行 `.stat-d` 只加在前四张卡上，由 `statPeriod()` / `rowsInPeriod()` / `statDelta()` 生成：周期取 `colFilters["日期"]` 的 daterange，上一周期是紧挨开始日之前同样天数；日期筛选不是区间时整行不输出。比率类一律先求和再相除，不对每行比率取平均。窄屏主卡独占整行靠 `.stats .stat.stat-main{flex-basis:100%}`，别写成 `.stat-main`（与 `.stats .stat` 同特异性会被覆盖）。
- **明细条不放 ROI**（v3.6.1 定）：全站口径只有汇总表的「平衡投产」`calcRoi()` = `1 ÷ ((推广费+净利润)÷成交额)`，回答「投产比掉到多少开始亏」。别再往统计条加「销售额 ÷ 推广花费」的 ROAS 卡——两个比数同屏会差近一倍，容易被当成算错。要加就在卡片名上明确写 ROAS 并附公式说明。
- **汇总页图表** `#sumChart` + `paintSumChart(rows, arr)`：按天用 `chartSvg()` 画净利润/推广花费双线，按店铺用 `.shop-bar` 的 HTML 条形，按链接不画；少于 2 天 / 少于 2 家店铺时连容器都不出现。`dailySeries` 与 `chartSvg` 定义在「调整记录模块」的闭包里，页面侧只能经 `window.__chart.series` / `window.__chart.svg` 调用；`chartSvg` 的 `opt.colors` 是新增的逐指标颜色覆盖，不传就走 `CHART_METS` 默认色。
- **图表悬停**（v3.7.0 起）：`attachChartHover(host, series, marks)` 是唯一实现，经 `window.__chart.hover` 暴露。`chartSvg()` 会把绘图区上下边界、指标顺序、颜色、每个点的 x/y 写到 `<svg data-geo / data-mets / data-colors / data-pts>`，悬停只读这些属性，不重复算坐标。**每次 `chartSvg()` 渲染出新 svg 后都要重新调一次 hover**（旧 svg 被替换，绑在上面的监听会一起没）；不要往图表里加 `<title>`，会和浮动面板打架。
- **调整标记点击**：`marks` 项需要 `{date,label,id,linkId}`，`chartSvg` 会在每个标记上盖一个 14px 宽的透明 `.ch-adj-hit`，点击走 `jumpToAdj(date, linkId)`（台账内），按 linkId + 日期定位、落到当天第一条，**不要改成文字匹配**。`chartSvg` 里的线、点都已 `pointer-events="none"`，只有那个矩形能点。
- **视图设置**（v3.7.0 起，v3.7.1 加「亏损行底色」）：`prefs.dataBars`（布尔）+ `prefs.lossTint`（布尔，默认 `true`）+ `prefs.density`（`compact`/`normal`），存 `plb_prefs_v1`，**没有独立 localStorage 键**，所以构建自检仍是 `get=11 set=15 del=0`。`applyViewPrefs()` 是唯一出口（切 `bars-on`/`loss-on`/`dense` 三个 class + 更新开关 aria + 重渲染），别直接改 `tableWrap` 的 class。亏损行底色的 CSS 全部挂在 `#tableWrap.loss-on` 下，关掉只影响底色，`is-loss` 仍留在行上。
- **固定列**：`PIN_COLS` 决定哪几列固定在最左（图片、店铺款式编码），`pinCols()` 负责把顺序摆正。`.stk` 的 `left` **一律由 `syncSticky()` 量 `offsetWidth` 累加得出**，不许写死；渲染、显示列变化、行高切换、窗口 resize 后都要重算。拼 class 时注意 `stkCls()` 返回带前导空格的字符串，别再 `.trim()` 后拼到 `clickable` 后面（会变成 `clickablestk`，固定失效）。
- **海报墙筛选胶囊**（v3.7.0 起）：`.fchip` 只是外壳，「结论」「状态」必须保留原生 `<select>` 透明叠层，键盘和 `change` 事件才不受影响；「时段」是胶囊包住原三段按钮，「店铺」是胶囊按钮 + 原多选面板。文字与 `on` 态统一由 `paintLgFilters()` 维护，重置按钮的显隐也在里面。
- **进度胶囊**：`progress.start(text)` / `progress.update({done,total,text})` / `progress.end()`。300ms 内结束不显示，`total` 传 `null` 走不确定动画。耗时流程必须用 `try/finally` 保证 `end()` 被调用，否则胶囊会一直挂在页面上。
- **取消运行中的任务**（v3.7.1 起）：关掉正在跑任务的弹窗**必须等于取消**，否则后台还在跑、胶囊一直转。一键抓取的写法可参照：页面 `jstCancelRun()` 自增令牌 `JST_RUN` + 发 `jst:abort` + `progress.end()` + 恢复按钮；后台置 `jstAbort` 并在每个可中断点 `jstTick()` 抛错退出。进行中的异步链每过一个 `await` 都要检查令牌是否过期，过期就静默 `return`，既不写状态也不再补错误提示。
- **视图页签是 `<button role="tab">`**（v3.6.0 起）：`#viewTabs` 带 `role="tablist"`，切视图统一走 `paintViewTabs(v)`，class 和 `aria-selected` 一起改；`button.vtab` 的外观重置用零优先级的 `:where()` 写在 `.vtab` 规则之前，否则会盖掉现有皮肤。汇总页分组、台账时段里的 `.vtab` 仍是 `<span>`，不要顺手改。
- 涨跌语义色用 `--pos` / `--neg`（浅色 #248a3d / #d70015，深色 #30d158 / #ff453a），不要用 `#34c759` 这类亮绿，白底对比度不够。`--text3` 浅色为 `#6e6e73`，改动前先算对比度。

## 发布与推送（双远端）

- 两个远端：`github` = `https://github.com/adolfsu/ad-ledger.git`，`cnb` = `https://cnb.cool/adolfsu/ad-ledger.git`，主分支都是 `main`。交付时两端都要推到同一个提交。
- **CNB 推送报 `Repository Not Found` 一般是凭据问题，不是仓库不存在**（无写权限时 CNB 也回 404）。本仓库已把凭据助手按域名分流写进 `.git/config`：先 `[credential] helper =`（空值重置，**必须排在最前**，否则会把后面的域名级助手一起清掉），再 `[credential "https://cnb.cool"] helper = !cnb git-credential`，再 `[credential "https://github.com"] helper = manager`。GitHub 继续用系统凭据管理器，CNB 走 `cnb` CLI 的 token；换机器或 clone 新副本后若再遇到 404，先补这三条，再用 `git ls-remote <远端>` 验证读权限、`git push` 验证写权限。
- `*.zip` 走 `.gitignore`，发布包不进仓库；`投放利润看板<版本>.zip` 由 `extension/` 现压，打包后用 zip 内文件大小与 `extension/` 逐个比对，确认没有残留旧产物。
- `bridge/data/` 含真实经营数据，**永远不进仓库**；提交前用 `git status` 确认只出现源码与文档。
