"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const reports = require("../extension/reports.js");
const { normalizeDiagnosisItems } = require("../extension/ai-core.js");
const { dataDir } = require("./settings.js");
const directory = path.join(dataDir, "reports");
const validKey = /^[0-9a-f]{64}$/;

function read(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}
function fileKey(record) {
  return createHash("sha256").update(JSON.stringify([reports.agentName(record.agent).toLowerCase(), record.scopeKey || "", String(record.id)])).digest("hex");
}
function archive(record, snapshot) {
  if (!record?.id || !record.items?.length) return;
  const key = fileKey(record);
  const file = path.join(directory, key + ".json");
  if (fs.existsSync(file)) return get(key);
  const frozen = { ...reports.freeze(record, snapshot), remoteKey: key };
  if (!frozen.count) return;
  fs.mkdirSync(directory, { recursive: true });
  const tmp = path.join(directory, randomUUID() + ".tmp");
  fs.writeFileSync(tmp, JSON.stringify(frozen), { flag: "wx" });
  try { fs.linkSync(tmp, file); return frozen; }
  catch (error) { if (error.code !== "EEXIST") throw error; return get(key); }
  finally { fs.unlinkSync(tmp); }
}
function publish(record, snapshot, latestFile, write) {
  const previous = read(latestFile);
  if (previous?.id && !fs.existsSync(path.join(directory, fileKey(previous) + ".json"))) archive(previous, snapshot);
  if (!record.analysisVersion && record.scopeKey && record.scopeKey === snapshot?.scopeKey) record = {...record, analysisVersion:snapshot.analysisVersion || ""};
  const saved = archive(record, snapshot);
  if (!saved) throw Object.assign(Error("请交回报表范围内的链接及有效分类。"), {status: 400});
  const latest = read(latestFile);
  if (!latest || saved.at > latest.at || (saved.at === latest.at && saved.remoteKey > fileKey(latest))) {
    write(latestFile, { ...record, id:saved.id, agent:saved.agent, at:saved.at, atIso:new Date(saved.at).toISOString(),
      presetId:saved.presetId, analysisVersion:saved.analysisVersion, items:normalizeDiagnosisItems(saved.items).items });
  }
  return saved;
}
function keys() {
  try { return fs.readdirSync(directory).filter(n => n.endsWith(".json") && validKey.test(n.slice(0,-5))).map(n => n.slice(0,-5)); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
}
function get(key) { return validKey.test(key) ? read(path.join(directory, key + ".json")) : null; }
function upgradeFigures(snapshot, write, loadRows) {
  const marker = path.join(dataDir,"report-figures-upgrade.json");
  if (!snapshot?.scopeKey || !snapshot.digests?.length || read(marker)?.version === 2) return;
  const available = new Map(snapshot.digests.map(d => [reports.linkKey(d.linkId),reports.figures(d,snapshot.scope)]));
  let originalTable;
  for (const key of keys()) {
    const report = get(key);
    if (!report || report.figureCount === report.count) continue;
    const sameSnapshot = report.scopeKey === snapshot.scopeKey && (!report.analysisVersion || report.analysisVersion === snapshot.analysisVersion) &&
      (!report.fromDate || report.fromDate === snapshot.scope?.fromDate) && (!report.toDate || report.toDate === snapshot.scope?.toDate);
    // 习惯、待办和核查记录也会改变分析版本。若经营原表仍在，按原批次、店铺与日期重新汇总。
    if (!sameSnapshot && originalTable === undefined) {
      const box = loadRows();
      originalTable = snapshot.meta?.at && box?.rows?.length && box.syncedAt === snapshot.syncedAt
        ? reports.tableLookup(box.rows,reports.tableFingerprint(snapshot.meta,box.rows)) : null;
    }
    const byId = sameSnapshot ? available : originalTable?.original(report);
    if (!byId?.size) continue;
    const items = report.items.map(it => {
      const data = !it.figures && byId.get(reports.linkKey(it.linkId));
      return data ? {...it,figures:data} : it;
    });
    const figureCount = items.filter(it => it.figures).length;
    if (figureCount > (report.figureCount || 0)) write(path.join(directory,key + ".json"), {...report,items,figureCount});
  }
  write(marker, {version:2});
}
module.exports = { archive, publish, keys, get, upgradeFigures };
