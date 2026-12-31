// A daily Telegram message about vouchers that are about to expire. Sending only: no webhook, polling or commands.
// The bot token is part of the URL and a club's error can echo the member's ID, so logs carry only fixed text, club ids,
// counts, HTTP statuses and error names.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as own from "./own.js";
import { israelDate } from "./rank.js";
import { dueRows } from "./server.js";

const DEFAULT_DAYS = [3, 14];
const DEFAULT_HOUR = 9;
const FIRST_TICK_MS = 90_000;
const TICK_MS = 10 * 60 * 1000;
const RETELL_DAYS = 7;
// Telegram takes 4096 characters; the rest of the room is for the clubs that could not be checked.
const LIST_CHARS = 3800;
const ITEM_CHARS = 200;

const dir = () => process.env.DATA_DIR || "data";
const file = () => path.join(dir(), "reminder.json");
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const hourInIsrael = (date) => Number(date.toLocaleString("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", hourCycle: "h23" }));
const whole = (text, max) => (/^\d+$/.test(text) && Number(text) <= max ? Number(text) : null);

/** null when the reminder is off; a log line names a variable that is wrong, never its value. */
export function reminderConfig(env) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  if (!token && !chatId) return null;
  if (!token || !chatId) {
    console.error(`reminder: off, ${token ? "TELEGRAM_CHAT_ID" : "TELEGRAM_BOT_TOKEN"} is not set`);
    return null;
  }
  if (!/^\d+:[\w-]+$/.test(token)) {
    console.error("reminder: off, TELEGRAM_BOT_TOKEN is not a bot token");
    return null;
  }
  const read = (name, parse, fallback) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = parse(raw);
    if (value != null) return value;
    console.error(`reminder: ${name} is invalid; using the default`);
    return fallback;
  };
  const days = read("CLUBS_REMINDER_DAYS", (raw) => {
    const list = raw.split(",").map((part) => whole(part.trim(), 365));
    return list.includes(null) ? null : [...new Set(list)].sort((a, b) => a - b);
  }, DEFAULT_DAYS);
  return { token, chatId, days, hour: read("CLUBS_REMINDER_HOUR", (raw) => whole(raw, 23), DEFAULT_HOUR) };
}

const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

/** null when the file is there but can't be read: then what was announced is unknown, so nothing is done. */
function loadState() {
  let saved;
  try {
    saved = fs.readFileSync(file(), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { announced: {}, clubs: {} };
    console.error(`reminder: cannot read reminder.json (${e.code ?? e.name})`);
    return null;
  }
  let state = {};
  try {
    state = object(JSON.parse(saved));
  } catch {
    console.error("reminder: reminder.json is corrupt; starting over");
  }
  return { checked: state.checked, announced: object(state.announced), clubs: object(state.clubs) };
}

function saveState(state) {
  try {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(`${file()}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${file()}.tmp`, file());
    return true;
  } catch (e) {
    console.error(`reminder: cannot write reminder.json (${e.code ?? e.name})`);
    return false;
  }
}

// Never the code, not even hashed: a hash of a short code is easy to guess back.
const keyOf = (r, lastDay) => crypto.createHash("sha256").update(JSON.stringify([r.source, r.added_by_hand ? r.id : r.order, r.ordered, r.item, lastDay])).digest("hex");

/** A club's title with any of this run's codes, and any run of digits long enough to be an ID, taken out. */
function clean(item, codes) {
  let text = String(item ?? "").replace(/\s+/g, " ");
  for (const code of codes) text = text.replaceAll(code, "…");
  return text.replace(/\d{7,}/g, "…").slice(0, ITEM_CHARS);
}

const known = (amount) => amount != null && Number.isFinite(Number(amount));

/** The rows that crossed a threshold not yet announced, as message lines, soonest first. */
function newLines(rows, days, announced, today) {
  const codes = rows.map((r) => String(r.code ?? "")).filter((c) => c.length >= 4).sort((a, b) => b.length - a.length);
  const lines = new Map();
  for (const r of rows) {
    if (r.error) continue;
    const date = String(r.event_date ?? r.valid_until).slice(0, 10);
    const left = daysBetween(today, date);
    const at = left >= 0 ? days.find((d) => d >= left) : undefined;
    if (at === undefined) continue;
    const key = keyOf(r, r.event_date ?? r.valid_until);
    if (announced[key] && at >= announced[key].at) continue;
    const same = JSON.stringify([key, r.value, r.balance]);
    const line = lines.get(same);
    if (line) line.quantity += Number(r.quantity) || 1;
    else lines.set(same, { key, at, date, source: r.source, item: clean(r.item, codes), value: r.value, balance: r.balance, quantity: Number(r.quantity) || 1 });
  }
  return [...lines.values()];
}

function textOf({ source, item, quantity, value, balance, date }) {
  const worth = known(balance) ? `נותר ${Number(balance)} ₪` : known(value) ? `שווי ${Number(value)} ₪` : null;
  return ["• " + source, item, `×${quantity}`, worth, date.split("-").reverse().join("/")].filter(Boolean).join(" · ");
}

function compose(lines, failed) {
  const listed = [];
  const parts = [];
  if (lines.length) {
    let text = "תזכורת: עומדים לפוג\n";
    for (const line of lines) {
      const next = `${text}\n${textOf(line)}`;
      if (next.length > LIST_CHARS) break;
      text = next;
      listed.push(line);
    }
    if (listed.length < lines.length) text += `\nועוד ${lines.length - listed.length} בתזכורת הבאה`;
    parts.push(text);
  }
  if (failed.length) parts.push(`לא ניתן היה לבדוק את: ${failed.map((s) => s.name).join(", ")}`);
  return { text: parts.join("\n\n"), listed };
}

async function send({ token, chatId }, text, fetch) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok && (await res.json())?.ok === true) return true;
    console.error(`reminder: Telegram did not take the message (HTTP ${res.status}); trying again tomorrow`);
  } catch (e) {
    console.error(`reminder: sending failed (${e.name}); trying again tomorrow`);
  }
  return false;
}

const statusOf = (source) => {
  try {
    return source.status();
  } catch {
    return {};
  }
};

/** Once a day, from the configured hour: asks the clubs and sends one message if there is something to say. */
export async function remindOnce(config, { sources, now = new Date(), fetch = globalThis.fetch, timeoutMs = 180_000 } = {}) {
  if (hourInIsrael(now) < config.hour) return;
  const today = israelDate(now);
  const state = loadState();
  if (!state || state.checked === today) return;
  // Saved before any club is asked: a restart or a crash must not ask them again today.
  state.checked = today;
  state.announced = Object.fromEntries(Object.entries(state.announced).filter(([, a]) => a?.date >= today));
  if (!saveState(state)) return;

  const rows = await dueRows(config.days.at(-1), { sources, today, timeoutMs });
  const failed = [];
  const asked = sources.filter((s) => s.vouchers);
  // The hand-added vouchers are named only when their file can't be read.
  if (rows.some((r) => r.source === own.SOURCE && r.error)) asked.push({ id: "own", name: own.SOURCE, status: () => ({ ready: true }) });
  for (const s of asked) {
    const club = (state.clubs[s.id] ??= {});
    if (!rows.some((r) => r.source === s.name && r.error)) {
      club.seen = true;
      continue;
    }
    console.error(`reminder: could not check ${s.id}`);
    // A club the user never signed in to is not worth a weekly message.
    const status = statusOf(s);
    if ((club.seen || status.ready || status.login_failed) && !(club.told && daysBetween(club.told, today) < RETELL_DAYS)) failed.push(s);
  }
  saveState(state);

  const lines = newLines(rows, config.days, state.announced, today);
  if (!lines.length && !failed.length) return;
  const { text, listed } = compose(lines, failed);
  if (!(await send(config, text, fetch))) return;
  // A key with a line that didn't fit stays new, so it goes out tomorrow.
  const left = new Set(lines.slice(listed.length).map((l) => l.key));
  for (const { key, at, date } of listed) if (!left.has(key)) state.announced[key] = { at, date };
  for (const s of failed) state.clubs[s.id].told = today;
  saveState(state);
  console.error(`reminder: sent ${listed.length} lines, ${failed.length} clubs unchecked`);
}

export function startReminder(sources) {
  const config = reminderConfig(process.env);
  if (!config) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await remindOnce(config, { sources });
    } catch (e) {
      console.error(`reminder: failed (${e.name})`);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, FIRST_TICK_MS).unref();
  setInterval(tick, TICK_MS).unref();
}
