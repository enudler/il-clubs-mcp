import fs from "node:fs";
import { dataFile, writePrivate } from "./util.js";

// The day's paid total and refused payments, on disk so a restart or a crash keeps them. Storage only: errors throw,
// and web.js refuses to pay.
function readDay(name, key, today, valid, none) {
  let text;
  try {
    text = fs.readFileSync(dataFile(name), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return none; // nothing yet
    throw e;
  }
  const saved = JSON.parse(text) ?? {};
  if (typeof saved.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(saved.day) || !valid(saved[key])) throw new Error("not a day total");
  // Starting over here could allow the limit twice: the clock went back, or the file was edited.
  if (saved.day > today) throw new Error(`dated ${saved.day}, after today (${today})`);
  return saved.day === today ? saved[key] : none;
}

export const readSpent = (today) => readDay("spent.json", "total", today, (n) => Number.isFinite(n) && n >= 0, 0);
export const writeSpent = (day, total) => writePrivate(dataFile("spent.json"), JSON.stringify({ day, total }));
export const readRefused = (today) => readDay("refused.json", "counts", today, (c) => c !== null && typeof c === "object", {});
export const writeRefused = (day, counts) => writePrivate(dataFile("refused.json"), JSON.stringify({ day, counts }));
