# 投放利润看板 · 本机 Agent 接入说明

## 准备

请在我的 Windows 电脑上完成当前客户端与投放利润看板的连接。请实际检查、配置并验证，最后用中文告诉我结果。日常使用目标是在当前 Agent 里发“分析投放链接”，回浏览器看板的「明细 → 查看报告」。

1. 先检查当前会话是否已提供 `analyze_ad_links`，并检查本机看板服务。已安装时读取 `%LOCALAPPDATA%\AdLedgerAgent\connection.json` 确认服务端口和 `directory`（指向 bridge 目录），仅在本机使用其中的令牌。默认健康检查是 `GET http://127.0.0.1:3847/api/health`，返回的 `app` 应为 `adledger-bridge`。`reportHistory: true` 表示支持多来源报告，`reportFigures: true` 表示诊断会保存经营数据。已就绪就直接验证工具。
2. 首选本机的「投放利润看板-Agent连接包3.12.1」或与插件相配的更新版本。包内应有 `bridge/windows.js`、`bridge/mcp.js`、`bridge/server.js`、`bridge/reports.js`、`extension/reports.js` 和 `extension/ai-core.js`。新装时将 ZIP 解压到固定的用户目录。旧版升级时，按 `connection.json` 的 `directory` 找到原安装位置，将新版程序文件解压或复制到相同的相对路径，保留数据目录和客户端配置。若只有项目源码，项目根目录可直接当作连接包。需要源码时，从 `https://github.com/adolfsu/ad-ledger` 或镜像 `https://cnb.cool/adolfsu/ad-ledger` 获取。若无访问权限，请用户提供与插件同版本的连接包 ZIP。
3. 执行 `node --version` 检查 Node.js 18 或更高版本。找不到 `node` 时，先查找本机已安装的 Node，再尝试在当前用户下安装官方 Node.js LTS。随后从含 `bridge` 的目录运行下方当前客户端的命令。配置已正确、仅服务较旧时，运行 `node bridge/windows.js --service-only`。安装程序会核实并重启同目录的旧服务，设置随 Windows 登录启动。若端口冲突，请先核实其归属。若只能使用云端、无法读本机文件或需要用户本人授权，请说清具体原因，并只给出当前所需的一步，包括窗口名、按钮名和本机的实际填写值。

## Codex

你是本机 Codex。运行 `node bridge/windows.js --client=codex`。检查 `codex mcp get ledger_board --json` 的 stdio 配置，程序应是已安装的 Node，参数是本项目 `bridge/mcp.js` 的绝对路径。若需手动注册，使用 `codex mcp add ledger_board -- <Node绝对路径> <mcp.js绝对路径>`，将示例位置换为本机实际文件。若已有同名但指向其他项目的配置，保留它并说明冲突。会话尚未刷新时，请用户在 Codex 新开一个聊天。

## WorkBuddy

你是本机 WorkBuddy。运行 `node bridge/windows.js --client=workbuddy`。核对 `~/.workbuddy/mcp.json` 的 `mcpServers.ledger_board`，参数为本项目 `bridge/mcp.js` 的绝对路径和 `--client=workbuddy`。用户使用自定义目录时，合并 `%LOCALAPPDATA%\AdLedgerAgent\workbuddy-mcp.json` 中这一个条目，保留其他连接器。首次信任需要用户本人操作，请告诉用户“打开专家·技能·连接器 → 连接器 → 自定义连接器，在 ledger_board 下点信任，确认启用，再新建任务”。列表未刷新时，从「关于 → 退出 WorkBuddy」完全退出再打开。

## DeepSeek Harness

你是本机 DeepSeek Harness（DSH）。运行 `node bridge/windows.js --client=dsh`。按 `DSH_HOME`（未设置时为 `~/.dsh`）核对 `cordis.patch.yml` 的 `adledger-board` 条目。它使用 `@deepseek-ai/dsh-mcp-client`、服务名 `ledger_board`、`stdio`、本项目的 `bridge/mcp.js` 和 `--client=dsh`。保留现有模型和其他插件。自定义部署可用 `--patch` 加载 `%LOCALAPPDATA%\AdLedgerAgent\dsh-ledger.patch.yml`。需用户操作时，说“重新打开 DSH，在已有模型的新会话里发‘分析投放链接’”。

## 豆包工作

你是豆包工作的本地电脑任务。运行 `node bridge/windows.js --client=doubao`。读取 `%LOCALAPPDATA%\AdLedgerAgent\豆包工作连接.txt` 获取本机脚本的实际绝对路径。先查找已有的「投放链接分析」并复用。若可配置连接器，添加或编辑该连接；若界面需要用户操作，请直接列出可复制的两栏实际值。入口是「插件·技能·连接器 → 连接器 → 添加/编辑」，名称填「投放链接分析」，类型选 STDIO，运行命令只填 `node`，参数单独填本机 `bridge/doubao.js` 的完整路径，环境变量留空。保存后如显示运行失败，点「重新启动」。在「新工作任务」选「本地电脑」，必要时用 @ 选择该连接器。

## 验收与日常使用

1. 核实健康检查的 `reportHistory` 和 `reportFigures` 均为 `true`，数据目录与登记一致，再在本客户端列出 `analyze_ad_links` 工具。配置已写入、但会话尚未加载时，逐步指导用户完成上面所说的客户端步骤，并在新会话复核。设置验收只需列出工具。用户发起分析后再生成报告。
2. 设置完成即可告诉用户“在看板导入或抓取利润表，再对我说‘分析投放链接’”。当用户要求分析时，用本客户端名称首次调用 `analyze_ad_links`。依据报表、方案和已保存习惯分类，按工具返回的 `analysisId` 逐批交回 `items`，直到 `status` 为 `complete`。用户明确要求同一来源再做一份时，首调传 `restart: true`。
3. 告诉用户报表名称、日期范围、覆盖链接数，并指向「AI 诊断 → 按来源看」和「按商品对比」。平衡投产只作盈亏参考。具体数值引用报表已有指标。用户的日限额和具体调价幅度没有报表依据。
