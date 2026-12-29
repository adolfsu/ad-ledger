# 投放利润看板 · 本地 Agent 接口文档（供 Codex / WorkBuddy 等使用）

本接口用于在你的本机（`127.0.0.1`）打通 **Edge 投放利润看板插件** 与 **本地 Agent（Codex / WorkBuddy / 任意 AI 助手）** 的双向联动：

- **读出来**：Agent 直接读取最新导入/抓取的利润数据、每链接体检摘要（连续亏损天数、1/3/7日亏损额、稳定成交指标、平衡投产等）、历史调整记录、调整计划，以及你的**预设分析方案 + 个人操盘习惯本 + 纠偏记录 + 实战画像**。
- **写回去**：Agent 分析完之后，可以把**分类诊断卡片**和**规则/习惯优化建议单**直接推回 Edge 看板；你在看板里像内置 AI 一样看卡片、点曲线、一键加入调整计划、打勾同意规则升级。

---

## 一、在 Agent 中分析投放链接

1. **首次连接**　在顶栏「使用说明」点击所用客户端，把复制的指令发给该 Agent，让它设置并验收。在 Windows 上也可从固定目录运行 `node bridge/windows.js --client=codex|workbuddy|dsh|doubao`，其中 `--client=` 后只填所用客户端名称。双击 `启用本机Agent.cmd` 会尝试配置所有支持的客户端。需要 Node.js 18 或更高版本。[各客户端完整指令](../extension/Agent接入说明.md)
2. **选择客户端**　按下表完成首次接入。打开新的工作任务，按客户端提示授权「分析投放链接」。
3. **日常使用**　在看板导入利润表，向 Agent 发送 **“分析投放链接”**。Agent 按你的方案和习惯逐批检查，交回全部链接后，回明细页点 **「查看报告」**。报告显示报表名称、统计区间、已覆盖与应覆盖的链接数。关闭看板后可在下次打开时查看。

| 客户端 | 首次接入 |
| --- | --- |
| Codex | 安装程序通过 `codex mcp add` 注册 `ledger_board`。在本机 Codex 新聊天中确认工具可用。 |
| WorkBuddy | 连接包将 `ledger_board` 加入 `~/.workbuddy/mcp.json`。打开「专家·技能·连接器 → 连接器 → 自定义连接器」，在 `ledger_board` 下点一次「信任」，确认已启用，再新建任务。若列表里还没有它，从「关于 → 退出 WorkBuddy」完全退出并重开。如使用其他配置目录，可在「添加 MCP」中使用 `%LOCALAPPDATA%\AdLedgerAgent\workbuddy-mcp.json` 的内容。[官方入口](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector) |
| 豆包工作 | 打开「插件·技能·连接器 → 连接器」，添加或编辑「投放链接分析」，选 `STDIO`。运行命令填 `node`，参数单独填 `%LOCALAPPDATA%\AdLedgerAgent\豆包工作连接.txt` 中的 `doubao.js` 路径，环境变量留空。保存后如果仍显示「运行失败」，点「重新启动」。在「新工作任务」选「本地电脑」。[官方说明](https://www.doubao.com/work/docs/zh-cn/articles/705018132598.md) |
| DeepSeek Harness | 连接包在现有 DSH 用户目录的 `cordis.patch.yml` 添加看板工具。重新打开 DSH，用已配置模型的会话发起任务。自定义部署也可用 `--patch` 加载生成的 `dsh-ledger.patch.yml`。[官方配置说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/mcp-memory.zh.md) |

四个客户端均已通过用户端连接验证。不同客户端对同一报表独立分析，并行提交时各自续跑。同一客户端在报表和分析依据相同时可复用自己的完成记录。要保存该来源的新判断，发送“重新分析投放链接”。

原位升级时保留原安装目录和数据文件。仅更新服务可运行 `node bridge/windows.js --service-only`。安装程序会核对旧服务的回环端口、数据目录、进程、Node 和脚本路径，升级后用 `GET /api/health` 核实 `reportHistory` 和 `reportFigures` 为 `true`。

连接程序使用所在目录的 `bridge/data/` 保存已同步的报表。服务暂时离线时，浏览器保留最近一次待传报表，恢复后补传。浏览器完全退出期间，Agent 可使用最后一次已同步的报表，工具会给出其名称、统计区间和同步时间。若要取消登录启动，可在 `shell:startup` 中移除 `AdLedger Agent.lnk`。

### 使用原有 HTTP 接口的指令

- **模板 1：让本地 Agent 帮我全面分析并把卡片推回看板**
  > 请读取 `http://127.0.0.1:3847/api/snapshot`，按我的方案筛选优先链接，从各链接的 `review.evidenceKeys` 选择证据、核查方向及适用的已保存习惯。把 `scopeKey` 原样随分类结果发到 `POST http://127.0.0.1:3847/api/diagnosis`，并用五行以内说明先看哪些链接和原因。

- **模板 2：让本地 Agent 复盘我的操作习惯并帮我优化判断规则**
  > 请读取 `http://127.0.0.1:3847/api/presets` 和 `http://127.0.0.1:3847/api/snapshot`，重点查看我的 `feedback`（人工纠偏日志 & 采纳修改记录）以及 `actionStats`（历史调整有效率统计）。帮我复盘：现有阈值（3天连亏 / 30·100·200 大额亏损 / >30% 稳定成交）和习惯便签有哪些可以优化的地方？先和我讨论确认，确定后把修改建议通过 `POST http://127.0.0.1:3847/api/proposals` 推回看板让我一键应用。

---

## 二、HTTP 接口规范（默认 `http://127.0.0.1:3847`）

> 若设置了环境变量 `BRIDGE_TOKEN`，请求需附带请求头 `X-Bridge-Token: <你的令牌>`；默认本机免密。
> 所有数据同步时都会自动落盘到 `bridge/data/*.json`，即便未启动 HTTP 服务，Agent 也可直接读取该目录下的 JSON 文件。

| 方法与路径 | 作用 | 主要参数 / 返回 |
| :--- | :--- | :--- |
| `POST /api/analysis` | 分批获取分析材料并交回报告 | 首次传 `{ "agent": "Codex" }`。后续传 `analysisId` 和本批 `items`，直至 `status` 为 `complete`。每批最多 10 个链接，中断后可凭同一句指令继续。用户明确要求重算时首次传 `restart: true`。 |
| `GET /api/health` | 健康检查 | 返回同步时间、链接数、行数、待确认建议数 |
| `GET /api/snapshot` | **读取每链接体检摘要 + 三本档案 + 记录与计划** | 可选查询参数：`?shop=店铺名&flag=big_loss_7d&localCategory=stop&minAd=50&limit=50` |
| `GET /api/rows` | **查询原始逐日利润明细** | 可选查询参数：`?linkId=链接ID&shop=店铺&from=2026-12-01&to=2026-12-08&limit=500` |
| `GET /api/presets` | **读取全部预设分析方案、操盘习惯本、纠偏记录与实战画像** | 返回 `activePreset`, `presets[]`, `habits[]`, `feedback[]`, `actionStats` |
| `GET /api/diagnosis` | 查看最新外部诊断和已存报告编号 | 返回 `diagnosis` 与 `historyIds`。旧客户端仍可只读 `diagnosis`。 |
| `GET /api/diagnosis?report=<historyId>` | 读取一份在本机服务留存的报告 | 返回 `report`，含来源、完成时间、报表与方案、覆盖数和逐链接证据。`items[].figures` 保存可匹配原表的区间小计、日期与最近最多 14 天的逐日金额。 |
| `POST /api/diagnosis` | **推回分类诊断结果（看板直接渲染卡片）** | 见下方 JSON 格式 |
| `GET /api/proposals` | 查看待确认的规则优化与调整计划提议 | 加 `?all=1` 可含已处理项 |
| `POST /api/proposals` | **推回规则/习惯修改建议单或调整计划提议** | 见下方 JSON 格式（绝不自动覆盖用户设置，由用户在看板勾选应用） |

v3.12.2 起，每次同步都会生成 `batchId`。读取快照后，可向 `/api/rows` 或 `get_link_rows` 传入同一 `batchId`。仅推送摘要的批次会返回“暂无原始明细”，切换批次后请求旧明细会提示重新读取快照。待审核建议全部保留，已处理历史保留最近 30 张。

---

## 三、推回数据结构规范

### 1. `POST /api/diagnosis`（推回诊断卡片）

分类 `category` 仅允许以下 6 个固定值：
- `stop`：🔴 紧急止损 / 考虑关停
- `adjust`：🟠 持续亏损 / 继续调整
- `minor`：🟡 偶有亏损 / 择机微调
- `watch`：🔵 观察中 / 暂不动
- `scale`：🟢 盈利良好 / 建议拉升
- `ignore`：⚪ 低优先 / 忽略

```json
{
  "agent": "Codex",
  "presetId": "default_full",
  "scopeKey": "原样复制本次 snapshot.scopeKey",
  "items": [
    {
      "linkId": "1234567890",
      "category": "stop",
      "urgency": 5,
      "evidenceKeys": ["big_loss_7d", "after_adjustment"],
      "focus": "adjustment",
      "habitId": "h_init_loss"
    }
  ]
}
```

`scopeKey` 对应这次导入的报表、方案和筛选范围。插件自动加载匹配的诊断。`digests[].review` 给出已有待办、观察、复查恶化等状态和当前可引用的证据。`focus` 可取 `sales_ad`（查成交与推广费）、`adjustment`（查调整后走势）、`stability`（查成交稳定性）、`observe`（继续观察）。`habitId` 填实际用到的已保存习惯 ID，或留空。

直接推送时，带上稳定的 `agent` 名称和本次快照的 `analysisVersion`。可自定字符串 `id`，网络重试沿用同一 `id`。同一来源、范围与 ID 只保存首次提交的报告，重新分析使用新 ID。服务把各来源的进行中任务存于 `analysis-runs.json`，完整报告存于数据目录的 `reports/`。插件依照 `historyIds` 补收关页期间的报告，并在本机数据库保存网页版和接口 AI 的报告。默认比较同一范围，每来源、每链接计最近一次有效判断。具体留存、归档与跨报表查看方式见[插件安装说明](../插件安装说明.md)。

`digests[].roi` 是 `scope.fromDate` 至 `scope.toDate` 的平衡投产，仅作盈亏参考。平台日限额、实际投产和出价目标需要在投放后台核对。金额、阈值、走势说明由插件从当前报表和方案生成。

### 2. `POST /api/proposals`（规则与习惯建议、链接核查待办）

```json
{
  "agent": "WorkBuddy",
  "scopeKey": "原样复制本次 snapshot.scopeKey",
  "title": "根据近 10 次纠偏优化大额亏损与习惯规则",
  "note": "你在 3 次纠偏中都提到刚换主图 3 天内暂不关停，建议沉淀为固定习惯。",
  "ruleUpdates": {
    "presetId": "default_full",
    "thresholdsPatch": {
      "bigLoss1d": 35,
      "minStableRatio": 0.75
    },
    "customPromptAppend": "新品或刚换主图3天内的链接，除非7日累亏超200否则优先观察。",
    "addHabits": [
      "刚换主图或改标题 3 天内的链接，轻微亏损优先归为观察中，不急于关停付费。"
    ],
    "removeHabitIds": []
  },
  "planSuggestions": [
    {
      "linkId": "1234567890"
    }
  ]
}
```

每条核查待办只需 `linkId`。审核时由插件补齐当前报表的事实、方案和参考值，按链接去重。规则、阈值和习惯仍需使用者勾选同意，实际调整在操作后单独入账。

---

## 四、进阶：作为 MCP Server 直接挂进 Codex / WorkBuddy

`bridge/mcp.js` 提供日常使用的 `analyze_ad_links` 工具和同名快捷指令。另有 `get_board_snapshot`、`get_link_rows`、`get_presets_and_habits`、`push_diagnosis`、`push_rule_proposals`、`push_plan_suggestions` 六个接口用于查明细与处理提议。手动配置时，把示例路径换成本机实际路径。

```json
{
  "mcpServers": {
    "ledger_board": {
      "command": "node",
      "args": ["E:/AI/Project/利润查看及付费记录/bridge/mcp.js"]
    }
  }
}
```


## v3.16.0 推广摘要

扩展在总预览 → 导入 / 同步状态主动发送。POST /api/promotion 接收 {rows} 并原子替换最近一次本机快照。GET /api/promotion 或 MCP get_promotion_summary 返回 {syncedAt, rows}，时间为毫秒，空时间表示尚未推送。沿用 Host、Origin 与令牌检查。按 platform、shop、id、date 区分，code 为空表示待确认。cost / gmv / cpc 单位为元，ctr / cvr 为小数，空值保持 null。按平台分别计算归因成交额之和除以消耗之和。净利润直接取 ERP。推送为手动快照，分析前核对日期。

GET /api/promotion/schedule 按北京时间返回 day 和 due。扩展启用每日检查后，每 15 分钟查询本机服务，每天 9 点后最多触发一次专用目录最新文件检查。
