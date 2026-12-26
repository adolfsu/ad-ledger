"use strict";
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");

function stageRows(files, snapshot, rows, read, write) {
  snapshot.batchId = randomUUID();
  snapshot.rowsSlot = null;
  if (rows === null) return;
  const current = read(files.snapshot, null);
  const slot = current?.rowsSlot === 0 ? 1 : 0;
  write(files.rows + "." + slot, {batchId:snapshot.batchId, syncedAt:snapshot.syncedAt, count:rows.length, headers:snapshot.headers, rows});
  snapshot.rowsSlot = slot;
}

function currentRows(files, read, snapshot = read(files.snapshot, null)) {
  if (!snapshot) return null;
  if (snapshot.batchId && ![0,1].includes(snapshot.rowsSlot)) return null;
  const box = read(snapshot.batchId ? files.rows + "." + snapshot.rowsSlot : files.rows, null);
  if (!Array.isArray(box?.rows) || !box.syncedAt || box.syncedAt !== snapshot.syncedAt || box.batchId !== snapshot.batchId ||
      (Number.isInteger(snapshot.rowCount) && snapshot.rowCount !== box.rows.length)) return null;
  return box;
}

// HTTP 与 stdio MCP 是独立进程。命名管道把建议单的读、改、改名提交串行化。
async function editProposals(file, write, edit) {
  const id = "adledger-" + createHash("sha256").update(path.resolve(file)).digest("hex").slice(0,24);
  const address = process.platform === "win32" ? "\\\\.\\pipe\\" + id : path.join(os.tmpdir(), id + ".sock");
  const until = Date.now() + 5000;
  const lock = net.createServer(socket => socket.end());
  for (;;) {
    try {
      await new Promise((resolve,reject) => {
        lock.once("error",reject);
        lock.listen(address,()=>{ lock.removeListener("error",reject); resolve(); });
      });
      break;
    } catch (error) {
      if (error.code !== "EADDRINUSE" || Date.now() >= until) throw error;
      lock.removeAllListeners("listening");
      await delay(20);
    }
  }
  try {
    let old=[];
    try { old=JSON.parse(fs.readFileSync(file,"utf8")); } catch (e) { if(e.code!=="ENOENT") throw e; }
    const next=edit(old);
    let handled=0;
    write(file,next.filter(p=>p.status==="pending" || ++handled<=30));
  } finally { await new Promise(resolve=>lock.close(resolve)); }
}
const addProposal=(file,write,proposal)=>editProposals(file,write,list=>list.some(p=>p.id===proposal.id)?list:[proposal,...list]);
module.exports = { stageRows, currentRows, editProposals, addProposal };
