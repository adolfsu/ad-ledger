# 投放利润看板 · 本地 Agent 接口文档（供 Codex / WorkBuddy 等使用）

本接口用于在你的本机（`127.0.0.1`）打通 **Edge 投放利润看板插件** 与 **本地 Agent（Codex / WorkBuddy / 任意 AI 助手）** 的双向联动：

- **读出来**：Agent 直接读取最新导入/抓取的利润数据、每链接体检摘要（连续亏损天数、1/3/7日亏损额、稳定成交指标、平衡投产等）、历史调整记录、调整计划，以及你的**预设分析方案 + 个人操盘习惯本 + 纠偏记录 + 实战画像**。
- **写回去**：Agent 分析完之后，可以把**分类诊断卡片**和**规则/习惯优化建议单**直接推回 Edge 看板；你在看板里像内置 AI 一样看卡片、点曲线、一键加入调整计划、打勾同意规则升级。

---

## 一、30 秒上手（零技术门槛）

1. 双击项目根目录的 **`启动本地AI接口.bat`**（保持黑色小窗口开着即可，仅在 `127.0.0.1:3847` 本机运行，不连外网）。
2. 打开 Edge 浏览器里的「投放利润看板」插件 → 切到 **`🤖 AI 诊断`** 页 → 点击右上角 **`🔌 本地接口`**，确认显示绿色「在线」（插件在导入数据、抓取数据、记一笔或改规则时会自动推送，也可以手动点一次「立即推送」）。
3. 打开 **Codex** 或 **WorkBuddy**，直接把下面任意一段提示词复制发给它即可！

### 现成提示词模板（直接复制就能用）

- **模板 1：让本地 Agent 帮我全面分析并把卡片推回看板**
  > 请读取本地接口 `http://127.0.0.1:3847/api/snapshot`（包含我最新的商品体检摘要、当前分析预设、个人操盘习惯本和历史调整记录），严格按照预设里的分类标准和我的个人习惯，对所有链接完成分类诊断并给出具体调整建议。分析完成后，通过 `POST http://127.0.0.1:3847/api/diagnosis` 把结果推回我的投放利润看板（`agent` 填你的名字），并在对话里给我一份 5 行以内的重点汇报。

- **模板 2：让本地 Agent 复盘我的操作习惯并帮我优化判断规则**
  > 请读取 `http://127.0.0.1:3847/api/presets` 和 `http://127.0.0.1:3847/api/snapshot`，重点查看我的 `feedback`（人工纠偏日志 & 采纳修改记录）以及 `actionStats`（历史调整有效率统计）。帮我复盘：现有阈值（3天连亏 / 30·100·200 大额亏损 / >30% 稳定成交）和习惯便签有哪些可以优化的地方？先和我讨论确认，确定后把修改建议通过 `POST http://127.0.0.1:3847/api/proposals` 推回看板让我一键应用。

---

## 二、HTTP 接口规范（默认 `http://127.0.0.1:3847`）

> 若设置了环境变量 `BRIDGE_TOKEN`，请求需附带请求头 `X-Bridge-Token: <你的令牌>`；默认本机免密。
> 所有数据同步时都会自动落盘到 `bridge/data/*.json`，即便未启动 HTTP 服务，Agent 也可直接读取该目录下的 JSON 文件。

| 方法与路径 | 作用 | 主要参数 / 返回 |
| :--- | :--- | :--- |
| `GET /api/health` | 健康检查 | 返回同步时间、链接数、行数、待确认建议数 |
| `GET /api/snapshot` | **读取每链接体检摘要 + 三本档案 + 记录与计划** | 可选查询参数：`?shop=店铺名&flag=big_loss_7d&localCategory=stop&minAd=50&limit=50` |
| `GET /api/rows` | **查询原始逐日利润明细** | 可选查询参数：`?linkId=链接ID&shop=店铺&from=2026-12-01&to=2026-12-08&limit=500` |
| `GET /api/presets` | **读取全部预设分析方案、操盘习惯本、纠偏记录与实战画像** | 返回 `activePreset`, `presets[]`, `habits[]`, `feedback[]`, `actionStats` |
| `GET /api/diagnosis` | 查看当前已推回的外部诊断结果 | 返回 `diagnosis` 对象 |
| `POST /api/diagnosis` | **推回分类诊断结果（看板直接渲染卡片）** | 见下方 JSON 格式 |
| `GET /api/proposals` | 查看待确认的规则优化与调整计划提议 | 加 `?all=1` 可含已处理项 |
| `POST /api/proposals` | **推回规则/习惯修改建议单或调整计划提议** | 见下方 JSON 格式（绝不自动覆盖用户设置，由用户在看板勾选应用） |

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
  "summary": "本次共扫 42 个在投链接：紧急止损 3 个、需继续调整 7 个、盈利良好可拉升 5 个。",
  "items": [
    {
      "linkId": "1234567890",
      "category": "stop",
      "urgency": 5,
      "reason": "近7天累亏¥268（超过¥200大额线），已连续亏损4天，且3天前拉高投产后亏损仍未收窄。",
      "action": "建议立刻关停当前高耗计划，仅保留低限额防断流或直接止损。",
      "risk": "关停前确认是否有自然搜索承接",
      "suggestedPlan": {
        "plan": "稳定成本推广",
        "item": "计划状态",
        "before": "投放中",
        "after": "暂停止损",
        "reason": "连亏4天累亏¥268且前次调投产无效",
        "next": "关停观察3天，视自然转化再决定是否重启"
      }
    }
  ]
}
```

### 2. `POST /api/proposals`（推回规则/习惯优化建议 或 调整计划提议）

```json
{
  "agent": "WorkBuddy",
  "title": "根据近 10 次纠偏优化大额亏损与习惯规则",
  "note": "你在 3 次纠偏中都提到刚换主图 3 天内暂不关停，建议沉淀为固定习惯。",
  "ruleUpdates": {
    "presetId": "default_full",
    "thresholdsPatch": {
      "bigLoss1d": 35,
      "minStableDays": 5
    },
    "customPromptAppend": "新品或刚换主图3天内的链接，除非7日累亏超200否则优先观察。",
    "addHabits": [
      "刚换主图或改标题 3 天内的链接，轻微亏损优先归为观察中，不急于关停付费。"
    ],
    "removeHabitIds": []
  },
  "planSuggestions": [
    {
      "linkId": "1234567890",
      "platform": "PDD",
      "shop": "主力旗舰店",
      "title": "示例商品标题",
      "plan": "稳定成本推广",
      "item": "投产目标",
      "before": "2.0",
      "after": "2.2",
      "reason": "近3日累亏¥112，先小幅抬高投产控亏",
      "next": "观察3天利润率是否回正"
    }
  ]
}
```

---

## 四、进阶：作为 MCP Server 直接挂进 Codex / WorkBuddy

除了 HTTP 接口，我们还附带了零依赖的 MCP 脚本 `bridge/mcp.js`。如果你的本地 Agent 支持 MCP（stdio 模式），把下面配置加进 Agent 的 MCP 配置即可直接获得 `get_board_snapshot`、`get_link_rows`、`get_presets_and_habits`、`push_diagnosis`、`push_rule_proposals`、`push_plan_suggestions` 六个原生工具：

```json
{
  "mcpServers": {
    "adledger-board": {
      "command": "node",
      "args": ["e:/AI/WorkBuddy/作图参考/投放利润看板/bridge/mcp.js"]
    }
  }
}
```
