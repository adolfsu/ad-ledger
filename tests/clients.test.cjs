const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { CLIENTS, connection, workBuddyConfig, dshConfig, dshPatch, setupClients } = require("../bridge/clients.js");
const { registeredBridgeNode } = require("../bridge/windows.js");

test("重复安装保留其他工具、注释和用户停用的连接", () => {
  const wb = connection("workbuddy");
  const other = { command: "another-program", args: ["with spaces"], disabled: true };
  const merged = workBuddyConfig(JSON.stringify({ mcpServers: { other }, language: "zh" }), wb);
  assert.deepEqual(JSON.parse(merged), { mcpServers: { other, ledger_board: { ...wb, disabled: false } }, language: "zh" });
  assert.equal(workBuddyConfig(merged, wb), merged);
  assert.throws(() => workBuddyConfig(JSON.stringify({ mcpServers: { ledger_board: other } }), wb), /停用/);
  assert.throws(() => workBuddyConfig("{broken", wb));

  const patch = dshPatch(connection("dsh"));
  const yaml = "# 本机自选模型\r\n- id: sample\r\n  config: {}\r\n";
  const updated = dshConfig(yaml, patch);
  assert.ok(updated.startsWith(yaml));
  assert.deepEqual(JSON.parse(updated.slice(yaml.length + 2).trim()), patch);
  assert.equal(dshConfig(updated, patch), updated);
  const json = dshConfig("[]", patch);
  assert.deepEqual(JSON.parse(json), [patch]);
  assert.equal(dshConfig(json, patch), json);
  assert.throws(() => dshConfig("- id: adledger-board\n  disabled: true\n", patch), /同名/);
});

test("三个正式入口识别客户端，在空参数首调时取数，并按原任务提交结果", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adledger-client-test-"));
  const sent = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/health") return res.end(JSON.stringify({ app: "adledger-bridge", dataDir: dir }));
    assert.equal(req.url, "/api/analysis");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const args = JSON.parse(Buffer.concat(chunks));
    sent.push(args);
    res.end(JSON.stringify({ analysisId: "batch-a", status: args.items ? "complete" : "analyzing" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed;
    fs.rmdirSync(dir);
  });

  for (const [client, label] of Object.entries(CLIENTS)) {
    const entry = connection(client);
    const child = spawn(entry.command, entry.args, { env: { ...process.env, DATA_DIR: dir, PORT: String(server.address().port), BRIDGE_TOKEN: "" }, windowsHide: true });
    const exited = once(child, "close");
    const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let serial = 0;
    async function rpc(method, params) {
      const id = ++serial;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n");
      const response = JSON.parse((await lines.next()).value);
      assert.equal(response.id, id);
      return response.result;
    }
    try {
      assert.deepEqual((await rpc("tools/list", {})).tools.map(tool => tool.name), ["analyze_ad_links"]);
      assert.ok((await rpc("tools/call", { name: "push_diagnosis" })).isError);
      const request = args => rpc("tools/call", { name: "analyze_ad_links", arguments: args });
      await request({ agent: "lead", analysisId: "", items: [], restart: false });
      assert.deepEqual(sent.at(-1), { agent: label, restart: false });
      await request({ analysisId: "stale-id", items: [] });
      assert.deepEqual(sent.at(-1), { agent: label, analysisId: "stale-id", items: [] });
      const items = [{ linkId: "A", category: "watch", evidenceKeys: ["period_profit"] }];
      await request({ analysisId: "batch-a", items });
      assert.deepEqual(sent.at(-1), { agent: label, analysisId: "batch-a", items });
    } finally { child.stdin.end(); await exited; }
  }
});

test("豆包填写单使用客户端的 node，唤起看板时仍匹配安装用的 Node", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adledger-install-"));
  t.after(() => {
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
  });
  const installedNode = path.resolve("Program Files", "nodejs", "node.exe");
  const directory = path.dirname(require.resolve("../bridge/mcp.js"));
  assert.equal(connection("doubao", directory, installedNode).command, "node");
  setupClients(dir, { home: dir, dshHome: path.join(dir, ".dsh"), directory });
  const fields = fs.readFileSync(path.join(dir, "豆包工作连接.txt"), "utf8").split(/\r?\n/);
  assert.equal(fields[fields.indexOf("运行命令") + 1], "node");
  assert.equal(fields[fields.indexOf("参数（单独一项）") + 1], path.join(directory, "doubao.js"));

  assert.equal(registeredBridgeNode(dir), process.execPath);
  const saveEntry = script => fs.writeFileSync(path.join(dir, "mcp.json"), JSON.stringify({
    mcpServers: { ledger_board: { command: installedNode, args: [script] } }
  }));
  saveEntry(path.join(directory, "mcp.js"));
  assert.equal(registeredBridgeNode(dir), installedNode);
  saveEntry(path.join(dir, "unrelated.js"));
  assert.equal(registeredBridgeNode(dir), process.execPath);
});
