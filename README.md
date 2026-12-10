# 投放利润看板

本地优先的电商投放利润台账，把聚水潭报表里的成交、推广费和实际调整记录放在一起，查看每个链接的利润、平衡投产和调整后的走势。

日常筛选与存储在本机完成。使用内置 AI 时，插件将分析摘要发给配置的模型接口。也可选用本机 Agent，或通过坚果云 WebDAV 同步记录和习惯。

## 功能

- **今日待处理**（扩展版 v3.9.0）　导入报表即列出需要跟进的链接。点「查看趋势与记录」「加入待办」或「继续观察」，下次导入自动复查。严重亏损在顶栏轮播。
- **利润表**　按店铺、链接、日期汇总销售额、成本和推广费，查看毛利与区间平衡投产。
- **付费调整记录**：每次调价、调预算、改出价都记一笔（改动前 / 改动后 / 为什么改 / 后续计划），事后可回看这条调整到底有没有用。
- **调整计划**：还没动手时先把方案存成待办，不占调整记录、不带时间；真正改完点「✅ 已调整」，按确认时刻生成一条正常记录。
- **一键抓取**：扩展版在聚水潭页面里直连报表接口，选店铺 + 时间就能拉数据，不用手动导出再导入。
- **AI 诊断与习惯沉淀**（扩展版，v3.8.0）：先本地精确算账（3 天连亏 / 30·100·200 大额亏损 / >30% 且稳定成交防偶发单虚假高利），再经通用 OpenAI 兼容 API（或免 Key 分析包）生成 6 桶诊断卡片，支持联动抽屉、一键转调整计划、卡片纠偏与「三本档案」持续优化。
- **本地 Agent 双向接口**（扩展版，v3.8.0）：通过零依赖本机 HTTP 服务与 stdio MCP Server，让 Codex / WorkBuddy 直接读取看板数据、调整记录与三本档案，并把诊断卡片和规则优化建议单推回看板审核应用。
- **导出**：调整记录可导出 JSON 备份，调整计划可一键导出 Excel（10 列，带表头样式、冻结、筛选）。

## 两种使用方式

| 方式 | 说明 |
| --- | --- |
| 单文件版 `index.html` | 双击即用，零外部依赖，数据存在浏览器 `localStorage` |
| Edge / Chrome 扩展 `extension/` | 额外支持聚水潭一键抓取、下载监听、坚果云云同步、AI 诊断与本地 Agent 接口 |

安装步骤见 [插件安装说明.md](插件安装说明.md)：`edge://extensions/` 或 `chrome://extensions/` → 开发者模式 → 加载已解压的扩展程序 → 选择 `extension` 目录。

## 目录

```
投放利润看板/
├─ index.html          ← 唯一源码（单文件版），改逻辑只改这里
├─ 启动本地AI接口.bat  ← 启动本机 127.0.0.1:3847 本地 Agent 接口服务
├─ bridge/             ← 本地 Agent 接口（HTTP + MCP）与接入文档
│  ├─ server.js        ← 零依赖本机 HTTP 接口服务 + 自动落盘 bridge/data/
│  ├─ mcp.js           ← 零依赖 stdio MCP Server（6 个原生工具）
│  └─ AGENT_API.md     ← 给 Codex / WorkBuddy 使用的接口与提示词文档
├─ build/
│  ├─ build.js         ← 从 index.html 拆出 extension/（node build/build.js）
│  └─ icons.js         ← 生成扩展图标（node build/icons.js）
└─ extension/          ← 构建产物，Edge / Chrome 直接加载这个目录
   ├─ manifest.json
   ├─ app.html / app.js / store.js / sync.js
   ├─ import.js        ← 聚水潭导出文件的读取（扩展版）
   ├─ jst.js           ← 在聚水潭页面内调用报表接口（扩展版）
   ├─ ai-core.js       ← 本地算账体检引擎与三本档案纯逻辑（扩展版）
   ├─ ai.js            ← 「🤖 AI 诊断」页与本地接口联动界面（扩展版）
   └─ bg.js            ← 后台：云同步、下载监听、一键抓取、AI/本地接口代理
```

改完 `index.html` 要跑一次 `node build/build.js` 重新生成 `extension/`，否则扩展里还是旧代码。`manifest.json` 的版本号由构建脚本跟随页面上的版本徽章自动写入。

## 文档

- [插件安装说明.md](插件安装说明.md) — 安装、云同步、AI 诊断与常见问题
- [bridge/AGENT_API.md](bridge/AGENT_API.md) — 本地 Agent（Codex / WorkBuddy）HTTP 与 MCP 接入指南
- [CHANGELOG.md](CHANGELOG.md) — 版本更新记录
- [AGENTS.md](AGENTS.md) — 开发约定与关键实现细节
