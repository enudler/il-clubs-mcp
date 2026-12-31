import fs from "node:fs";
import path from "node:path";

// The day's paid total, on disk so a restart or a crash keeps it. Storage only: errors throw, and web.js refuses to pay.
const file = () => path.join(process.env.DATA_DIR || "data", "spent.json");

export function readSpent(today) {
  let text;
  try {
    text = fs.readFileSync(file(), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return 0; // nothing paid yet
    throw e;
  }
  const { day, total } = JSON.parse(text) ?? {};
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(total) || total < 0) throw new Error("not a day total");
  // Starting from 0 here could allow the limit twice: the clock went back, or the file was edited.
  if (day > today) throw new Error(`dated ${day}, after today (${today})`);
  return day === today ? total : 0;
}

export function writeSpent(day, total) {
  const target = file();
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.tmp`;
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    fs.fchmodSync(fd, 0o600); // a leftover tmp keeps its own mode
    fs.writeFileSync(fd, JSON.stringify({ day, total }));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, target);
  try {
    const dirFd = fs.openSync(dir, "r");
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // Not every platform can open or sync a directory.
  }
}
