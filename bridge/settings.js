"use strict";

const fs = require("node:fs");
const path = require("node:path");
const configDir = process.platform === "win32" && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "AdLedgerAgent") : "";
const configFile = configDir && path.join(configDir, "connection.json");
let installed;
if (configFile && fs.existsSync(configFile)) {
  const cfg = JSON.parse(fs.readFileSync(configFile, "utf8"));
  if (cfg.directory && !path.relative(__dirname, cfg.directory)) installed = cfg;
}
const port = Number(process.env.PORT || installed?.port || 3847);
const dataDir = path.resolve(process.env.DATA_DIR || installed?.dataDir || path.join(__dirname, "data"));
const installedTarget = installed?.port === port && !path.relative(dataDir, installed.dataDir);
const token = String(process.env.BRIDGE_TOKEN ?? (installedTarget ? installed.token : "")).trim();

module.exports = { port, dataDir, token, configFile, configDir, installedTarget };
