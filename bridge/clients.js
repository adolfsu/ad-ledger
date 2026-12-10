"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const CLIENTS = Object.freeze({ workbuddy: "WorkBuddy", doubao: "豆包工作", dsh: "DeepSeek Harness" });
const SERVER_NAME = "ledger_board";

function connection(client, directory = __dirname, node = process.execPath) {
  if (!Object.hasOwn(CLIENTS, client)) throw Error("未知的看板客户端");
  // 豆包会按空格拆分运行命令；其本地 STDIO 环境已提供 node。
  if (client === "doubao") return { command: "node", args: [path.join(directory, "doubao.js")] };
  return { command: node, args: [path.join(directory, "mcp.js"), "--client=" + client] };
}

function workBuddyConfig(text, entry) {
  const config = text === null ? {} : JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!config || typeof config !== "object" || Array.isArray(config)) throw Error("用户配置应为 JSON 对象");
  if (!("mcpServers" in config)) config.mcpServers = {};
  const servers = config.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw Error("mcpServers 应为 JSON 对象");
  if (Object.hasOwn(servers, SERVER_NAME)) {
    const existing = servers[SERVER_NAME];
    if (existing?.disabled) throw Error("已有看板连接处于停用状态，可在连接器里启用");
    if (existing?.command === entry.command && JSON.stringify(existing.args) === JSON.stringify(entry.args)) return text;
    throw Error("已有同名连接，请在自定义连接器中核对程序和参数");
  }
  servers[SERVER_NAME] = { ...entry, disabled: false };
  return JSON.stringify(config, null, 2) + "\n";
}

function dshPatch(entry) {
  return { insert: [{ id: "adledger-board", name: "@deepseek-ai/dsh-mcp-client",
    config: { serverName: SERVER_NAME, transport: "stdio", ...entry } }] };
}

function dshConfig(text, patch) {
  const source = text ?? "";
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const line = "- " + JSON.stringify(patch);
  if (source.split(/\r?\n/).includes(line)) return source;
  const content = source.replace(/^\uFEFF/, "").trim();
  const conflict = /\bledger_board\b|\badledger-board\b/.test(source);
  // JSON 数组也是有效的 YAML。常规 YAML 列表直接追加，保留用户的注释、标签和模型设置。
  if (content.startsWith("[")) {
    const rows = JSON.parse(content);
    if (rows.some(row => JSON.stringify(row) === JSON.stringify(patch))) return source;
    if (conflict) throw Error("已有同名条目，请核对 DSH 的看板配置");
    return JSON.stringify([...rows, patch], null, 2) + eol;
  }
  if (conflict) throw Error("已有同名条目，请核对 DSH 的看板配置");
  const significant = content.split(/\r?\n/).filter(s => s.trim() && !s.trimStart().startsWith("#"));
  if (significant.length && (!/^-(?:\s|$)/.test(significant[0]) || significant.some(s => /^(---|\.\.\.)(?:\s|$)/.test(s)))) {
    throw Error("现有文件采用其他 YAML 布局，可通过独立的 dsh-ledger.patch.yml 接入");
  }
  return source + (source && !source.endsWith("\n") ? eol : "") + line + eol;
}

function readOptional(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

function mergeFile(file, update) {
  const previous = readOptional(file);
  const next = update(previous);
  if (previous === next) return;
  const temporary = file + "." + randomUUID() + ".tmp";
  fs.writeFileSync(temporary, next, { flag: "wx", mode: 0o600 });
  try {
    if (previous === null) fs.linkSync(temporary, file);
    else {
      if (readOptional(file) !== previous) throw Error("客户端正在保存配置，请稍后重试");
      fs.renameSync(temporary, file);
    }
  } finally { fs.rmSync(temporary, { force: true }); }
}

function setupClients(configDir, { home = os.homedir(), dshHome = process.env.DSH_HOME || path.join(home, ".dsh"), directory = __dirname, client } = {}) {
  const wb = connection("workbuddy", directory);
  const dsh = dshPatch(connection("dsh", directory));
  const doubao = connection("doubao", directory);
  const doubaoFile = path.join(configDir, "豆包工作连接.txt");
  if (!client || client === "doubao") fs.writeFileSync(doubaoFile, ["豆包工作 → 插件·技能·连接器 → 连接器 → 投放链接分析 → 编辑。首次使用时点「添加」。", "",
    "服务器名称", "投放链接分析", "传输类型", "STDIO", "运行命令", doubao.command, "参数（单独一项）", doubao.args[0],
    "环境变量", "留空", "", "保存。已有连接显示「运行失败」时，点「重新启动」。在新工作任务中选择「本地电脑」，发送「分析投放链接」。"].join("\r\n") + "\r\n", "utf8");
  if (!client || client === "workbuddy") fs.writeFileSync(path.join(configDir, "workbuddy-mcp.json"), JSON.stringify({ mcpServers: { [SERVER_NAME]: wb } }, null, 2) + "\n");
  if (!client || client === "dsh") fs.writeFileSync(path.join(configDir, "dsh-ledger.patch.yml"), JSON.stringify([dsh], null, 2) + "\n");
  const result = [];
  const targets = [
    ["WorkBuddy", path.join(home, ".workbuddy"), "mcp.json", text => workBuddyConfig(text, wb), "workbuddy-mcp.json"],
    ["DeepSeek Harness", dshHome, "cordis.patch.yml", text => dshConfig(text, dsh), "dsh-ledger.patch.yml"]
  ];
  for (const [name, dir, filename, update, fallback] of targets) {
    if (client && name !== CLIENTS[client]) continue;
    if (!fs.existsSync(dir)) { result.push(`${name} 可用 ${path.join(configDir, fallback)} 接入。`); continue; }
    try {
      mergeFile(path.join(dir, filename), update);
      result.push(name === "WorkBuddy"
        ? "WorkBuddy 配置已就绪。首次打开「专家·技能·连接器 → 连接器 → 自定义连接器」，找到 ledger_board，点「信任」并确认已启用，再新建任务。列表没有看板工具时，从「关于 → 退出 WorkBuddy」完全退出并重开。"
        : `${name} 配置已就绪。重新打开客户端，在已配置模型的新会话中发送“分析投放链接”。`);
    } catch (error) {
      const detail = error instanceof SyntaxError ? "现有配置的格式需要核对" : error.message;
      result.push(`${name} 需要手动接入（${detail}）。配置文件位于 ${path.join(configDir, fallback)}`);
    }
  }
  if (!client || client === "doubao") result.push(`豆包工作首次从自定义连接器添加，填写内容见 ${doubaoFile}`);
  return result;
}

module.exports = { CLIENTS, connection, workBuddyConfig, dshConfig, dshPatch, setupClients };
