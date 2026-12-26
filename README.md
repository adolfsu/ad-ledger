# 投放利润看板

本地优先的电商投放利润台账，把聚水潭报表里的成交、推广费和实际调整记录放在一起，查看每个链接的利润、平衡投产和调整后的走势。

日常筛选与存储在本机完成。使用内置 AI 时，插件将分析摘要发给配置的模型接口。也可选用本机 Agent，或通过坚果云 WebDAV 同步记录和习惯。

## 源码与数据

- GitHub：<https://github.com/adolfsu/ad-ledger>
- CNB：<https://cnb.cool/adolfsu/ad-ledger>

仓库只保存程序源码、测试和维护文档，不包含真实店铺、商品或经营明细。浏览器报表数据留在本机；本机 Agent 的运行数据写入 `bridge/data/`，该目录及扩展压缩包均不会提交到仓库。

## 功能

- **严重亏损提醒**（扩展版）　打开看板默认进入「明细」。顶部轮播当前方案命中亏损线的链接，点商品看趋势，点数量筛出对应明细。
- **利润表**　按店铺、链接、日期汇总销售额、成本和推广费，查看毛利与区间平衡投产。
- **付费调整记录**：每次调价、调预算、改出价都记一笔（改动前 / 改动后 / 为什么改 / 后续计划），事后可回看这条调整到底有没有用。
- **调整计划**：还没动手时先把方案存成待办，不占调整记录、不带时间；真正改完点「✅ 已调整」，按确认时刻生成一条正常记录。
- **一键抓取**：扩展版在聚水潭页面里直连报表接口，选店铺 + 时间就能拉数据，不用手动导出再导入。
- **AI 诊断与习惯沉淀**（扩展版，v3.8.0）：先本地精确算账（3 天连亏 / 30·100·200 大额亏损 / >30% 且稳定成交防偶发单虚假高利），再经通用 OpenAI 兼容 API（或免 Key 分析包）生成 6 桶诊断卡片，支持联动抽屉、一键转调整计划、卡片纠偏与「三本档案」持续优化。
- **本机 Agent 分析**　在顶栏「使用说明」点 Codex、WorkBuddy、DeepSeek Harness 或豆包工作的图标，把复制的说明发给它。接好后发送“分析投放链接”，回明细点「查看报告」。[四个客户端的设置与验收说明](extension/Agent接入说明.md)
- **多来源报告与商品对比**　在「AI 诊断」按来源、日期挑报告，或点商品看各家判断。两个视角都可核对该链接近期盈亏、成交和推广费，直接打开当前报表明细，或展开诊断当时的逐日数据。网页版 AI 从「复制分析包」回填，选择或填写来源名称后保存。诊断日期默认近 30 天，可切换近 7 天或全部日期。
- **导出**：调整记录可导出 JSON 备份，调整计划可一键导出 Excel（10 列，带表头样式、冻结、筛选）。

## 两种使用方式

| 方式 | 说明 |
| --- | --- |
| 单文件版 `index.html` | 双击即可打开。浏览器用 IndexedDB 保存报表、调整记录和计划，用 `localStorage` 保存偏好设置和报表索引。 |
| Edge / Chrome 扩展 `extension/` | 额外支持聚水潭一键抓取、下载监听、坚果云云同步、AI 诊断与本地 Agent 接口 |

在 `edge://extensions/` 或 `chrome://extensions/` 打开开发者模式，选择「加载已解压的扩展程序」，选中 `extension` 目录。切换扩展目录前，可在旧看板的「付费调整记录」导出 JSON 备份，再到新看板导入。详细步骤见 [插件安装说明](插件安装说明.md)。

## 目录

```
利润查看及付费记录/
├─ index.html          ← 单文件入口及两个版本共用的看板源码
├─ 启用本机Agent.cmd   ← 配置本机服务、登录启动项和 Agent 客户端
├─ 启动本地AI接口.bat  ← 启动本机 127.0.0.1:3847 本地 Agent 接口服务
├─ bridge/             ← 本地 Agent 接口（HTTP + MCP）与接入文档
│  ├─ server.js        ← 零依赖本机 HTTP 接口服务 + 自动落盘 bridge/data/
│  ├─ mcp.js           ← 本机 Agent 分析与查询工具
│  └─ AGENT_API.md     ← 给 Codex / WorkBuddy 使用的接口与提示词文档
├─ build/
│  ├─ build.js         ← 从 index.html 拆出 extension/（node build/build.js）
│  └─ icons.js         ← 生成扩展图标（node build/icons.js）
├─ tests/              ← AI 诊断、运营巡检与本机服务回归测试
└─ extension/          ← 浏览器直接加载的目录，含扩展专用源码和生成的页面
   ├─ manifest.json
   ├─ app.html / app.js / store.js / sync.js
   ├─ import.js        ← 聚水潭导出文件的读取（扩展版）
   ├─ jst.js           ← 在聚水潭页面内调用报表接口（扩展版）
   ├─ ai-core.js       ← 本地算账体检引擎与三本档案纯逻辑（扩展版）
   ├─ ai.js            ← 「🤖 AI 诊断」页与本地接口联动界面（扩展版）
   └─ bg.js            ← 后台：云同步、下载监听、一键抓取、AI/本地接口代理
```

构建和本机服务使用 Node.js 18 或更高版本。修改 `index.html` 后，在项目根目录运行 `node build/build.js`，生成 `extension/app.html` 和 `extension/app.js`，并同步 `manifest.json` 的版本号。扩展专用脚本在 `extension/` 中直接维护。

提交前可运行构建自检和全部测试：

```powershell
node build/build.js
node --test tests/analysis.test.js tests/operations.test.js tests/analysis-progress.test.cjs
```

## 文档

- [插件安装说明.md](插件安装说明.md) — 安装、云同步、AI 诊断与常见问题
- [Agent 接入说明](extension/Agent接入说明.md) 包含四份客户端设置指令，也是插件复制按钮的内容来源。
- [本机服务与报告接口](bridge/AGENT_API.md) 说明分批分析、推回诊断与查询历史报告的 HTTP 和 MCP 接口。
- [更新记录](CHANGELOG.md) — 版本变化与功能交付记录。
