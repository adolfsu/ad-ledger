"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { port, dataDir, token, configFile, configDir } = require("./settings.js");
const startupLink = "$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'AdLedger Agent.lnk'\n";
const nodePath = process.execPath;
const launcher = path.join(__dirname, "launch.vbs");

function powershell(script, registeredNode = nodePath, extraEnv = {}) {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'\n" + startupLink + script], {
    env:{...process.env, ADLEDGER_NODE:registeredNode, ADLEDGER_LAUNCHER:launcher, ...extraEnv}, encoding:"utf8", windowsHide:true, timeout:15000
  }).trim();
}

function registeredBridgeNode(directory = configDir) {
  // 桌面客户端可以自带 Node。启动项要按连接包安装时登记的程序和脚本一起核对。
  try {
    const entry = JSON.parse(fs.readFileSync(path.join(directory, "mcp.json"), "utf8")).mcpServers?.ledger_board;
    if (entry?.args?.length === 1 && entry.args[0] === path.join(__dirname, "mcp.js") &&
        typeof entry.command === "string" && path.isAbsolute(entry.command)) return entry.command;
  } catch { /* 较早的安装可能没有登记文件。 */ }
  return nodePath;
}

function wakeInstalledBridge(registeredNode = registeredBridgeNode()) {
  // 由桌面 Shell 启动已注册的入口，连接程序的生命周期独立于当前 Agent。
  return powershell(`if (Test-Path -LiteralPath $link) {
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    if ($s.Arguments -ceq ('"' + $env:ADLEDGER_LAUNCHER + '" "' + $env:ADLEDGER_NODE + '"')) {
      (New-Object -ComObject Shell.Application).ShellExecute($link, '', '', 'open', 0)
      'started'
    }
  }`, registeredNode) === "started";
}

function stopPreviousBridge(health) {
  if (health.app !== "adledger-bridge" || health.host !== "127.0.0.1" || health.port !== port ||
      !health.startedAt || path.relative(dataDir, String(health.dataDir || "")) !== "") return false;
  // 只重启本目录的旧 HTTP 服务。先取得进程句柄，再核对监听端口、程序、完整参数和启动时间。
  const result = powershell(`$listeners = @(Get-NetTCPConnection -LocalPort $env:ADLEDGER_PORT -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { return }
    $proc = Get-Process -Id $listeners[0].OwningProcess
    $null = $proc.Handle
    if ($proc.Path -ine $env:ADLEDGER_NODE) { return }
    $age = [int64]$env:ADLEDGER_STARTED - ([DateTimeOffset]$proc.StartTime).ToUnixTimeMilliseconds()
    if ($age -lt -1000 -or $age -gt 60000) { return }
    $info = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $proc.Id)
    $node = [regex]::Escape($env:ADLEDGER_NODE)
    $script = [regex]::Escape($env:ADLEDGER_SERVER)
    $pattern = '^\\s*(?:"' + $node + '"|' + $node + ')\\s+(?:"' + $script + '"|' + $script + ')\\s*$'
    if ($info.CommandLine -notmatch $pattern) { return }
    $proc.Kill()
    if ($proc.WaitForExit(5000)) { 'stopped' }`, registeredBridgeNode(), {
    ADLEDGER_PORT: String(port), ADLEDGER_STARTED: String(health.startedAt), ADLEDGER_SERVER: path.join(__dirname, "server.js")
  });
  return result === "stopped";
}

function setupCodex(mcp) {
  let binary = "codex.exe";
  if (spawnSync(binary,["--version"],{windowsHide:true}).error) {
    const bin = path.join(process.env.LOCALAPPDATA, "OpenAI", "Codex", "bin");
    const entries = fs.existsSync(bin) ? fs.readdirSync(bin).map(n=>path.join(bin,n,"codex.exe")).filter(f=>fs.existsSync(f)) : [];
    binary = entries.sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs)[0];
    if (!binary) return `本机未找到 Codex 命令。在 Codex 的 MCP 设置中添加 ledger_board，程序和参数见 ${path.join(configDir, "mcp.json")}。`;
  }
  const get = spawnSync(binary,["mcp","get","ledger_board","--json"],{encoding:"utf8",windowsHide:true});
  if (get.status===0) {
    const cfg=JSON.parse(get.stdout);
    if (cfg.transport?.args?.includes(mcp)) return "Codex 已连接看板。";
    return "Codex 已有名为 ledger_board 的其他配置，可用生成的配置另选名称。";
  }
  execFileSync(binary,["mcp","add","ledger_board","--",nodePath,mcp],{windowsHide:true,stdio:"pipe"});
  return "已给 Codex 添加看板工具。";
}

async function setup() {
  const serviceOnly = process.argv[2] === "--service-only";
  const client = serviceOnly ? undefined : process.argv[2]?.replace(/^--client=/, "");
  if (client && !["codex", "workbuddy", "dsh", "doubao"].includes(client)) throw Error("可选客户端为 codex、workbuddy、dsh、doubao。");
  if (process.platform !== "win32" || typeof fetch !== "function") throw Error("需要 Windows 和 Node.js 18 或更高版本。");
  const check = async () => {
    let response;
    try { response=await fetch(`http://127.0.0.1:${port}/api/health`,{signal:AbortSignal.timeout(2000)}); }
    catch(err){if(err.cause?.code==="ECONNREFUSED")return false;throw err;}
    const h=await response.json();
    if(h.app!=="adledger-bridge" || path.relative(dataDir,String(h.dataDir||""))!=="") throw Error(`端口 ${port} 已由其他服务或看板目录使用。请从原连接包所在目录升级，目录见 %LOCALAPPDATA%\\AdLedgerAgent\\connection.json。`);
    if(h.authRequired !== !!token) throw Error("当前运行的服务与安装配置的令牌设置不同，请核对后重新启用。");
    return h;
  };
  let online=await check();
  const registered = registeredBridgeNode();
  const serviceNode = fs.existsSync(registered) ? registered : nodePath;
  if (online && online.reportFigures !== true) {
    let stopped = false;
    try { stopped = stopPreviousBridge(online); } catch { /* 无法核实进程时由使用者重开服务。 */ }
    if (!stopped) throw Error("请在运行旧看板接口的「AdLedger Local Agent Bridge」窗口按 Ctrl+C，然后从原安装目录重新运行「启用本机Agent.cmd」。若服务随登录启动，可在更新原连接包后注销并重新登录 Windows。");
    online = false;
  }
  fs.mkdirSync(configDir,{recursive:true});
  const nextSettings = configFile + `.${process.pid}.tmp`;
  fs.writeFileSync(nextSettings, JSON.stringify({ directory:__dirname, dataDir, port, token }), { mode:0o600 });
  fs.renameSync(nextSettings, configFile);
  powershell(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    $s.TargetPath = Join-Path $env:WINDIR 'System32\\wscript.exe'
    $s.Arguments = '"' + $env:ADLEDGER_LAUNCHER + '" "' + $env:ADLEDGER_NODE + '"'
    $s.WorkingDirectory = Split-Path -Parent $env:ADLEDGER_LAUNCHER
    $s.Description = 'AdLedger local report service'
    $s.Save()`, serviceNode);
  if(!online) {
    wakeInstalledBridge(serviceNode);
    let ready=false;
    for(let i=0;i<25 && !ready;i++){await delay(300);ready=(await check())?.reportFigures === true;}
    if(!ready)throw Error("登录启动项已创建，但服务尚未就绪。请用「启动本地AI接口.bat」查看启动信息。");
  }
  if (serviceOnly) { console.log("看板服务已支持多来源报告和经营数据留存。"); return; }
  const mcp=path.join(__dirname,"mcp.js");
  const mcpFile=path.join(configDir,"mcp.json");
  fs.writeFileSync(mcpFile,JSON.stringify({mcpServers:{ledger_board:{command:serviceNode,args:[mcp]}}},null,2)+"\n");
  console.log(`本机接口在线，Windows 登录后自动启动。\n其他 Agent 的本地 MCP 配置位于 ${mcpFile}`);
  for (const message of require("./clients.js").setupClients(configDir, {client})) console.log(message);
  if (!client || client === "codex") console.log(setupCodex(mcp));
  console.log("在 Agent 中发送“分析投放链接”，完成后打开看板明细，点「查看报告」。");
}

if (require.main === module) setup().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports = { wakeInstalledBridge, registeredBridgeNode, stopPreviousBridge };
