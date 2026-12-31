// Gift cards and vouchers the user added by hand, in DATA_DIR/own-vouchers.json (mode 0600).
// A code or CVV is kept there in plain text. Only secret() returns it, for the vouchers page; everything else returns view().
// Each change reads the file, changes it and writes it with no await in between, so changes in one process can't interleave.
// Two processes on one data folder are not locked against each other.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cents, israelDate } from "./rank.js";

export const SOURCE = "נוסף ידנית";
const VERSION = 1;
// The largest amount the tools take: far above any real card, and far from where rounding to agorot overflows.
export const MAX_ILS = 1_000_000;
const MASK_FROM = 6;
const LONG_DIGITS = /\d(?:[ -]?\d){11,}/;
const file = () => path.resolve(process.env.DATA_DIR || "data", "own-vouchers.json");

const object = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const optional = (v, is) => v === undefined || is(v);
const string = (v) => typeof v === "string";
const amount = (v) => Number.isFinite(v) && v >= 0;
const realDate = (v) => string(v) && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

const entry = (v) =>
  object(v) &&
  [v.id, v.issuer, v.title].every((s) => string(s) && s) &&
  optional(v.value, amount) &&
  optional(v.balance, amount) &&
  optional(v.valid_until, realDate) &&
  optional(v.note, string) &&
  optional(v.added, string) &&
  optional(v.secret, (s) => object(s) && optional(s.code, string) && optional(s.cvv, string));

// Never with the parser's message or the cause: it quotes the file, which holds codes.
const damaged = () => Object.assign(new Error(`${file()} is damaged or unreadable; nothing was changed. Restore it from a backup, or move it away to start over.`), { damaged: true });

/** The saved vouchers, read every time. Only a missing file is an empty list: anything else that's wrong throws. */
function load() {
  let vouchers;
  try {
    vouchers = parse(fs.readFileSync(file(), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw damaged();
  }
  if (!vouchers) throw damaged();
  return vouchers;
}

/** The vouchers in a file's text, or null when its shape is wrong. */
function parse(text) {
  const data = JSON.parse(text);
  return data?.version === VERSION && Array.isArray(data.vouchers) && data.vouchers.every(entry) ? data.vouchers : null;
}

function write(vouchers) {
  const text = JSON.stringify({ version: VERSION, vouchers }, null, 1);
  // Checked as it will be read back: JSON turns a number it can't hold into null.
  if (!parse(text)) throw new Error("This would save a voucher that can't be read back, so nothing was changed.");
  const target = file();
  const tmp = `${target}.tmp`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // A leftover from a crash keeps its old mode, so it is removed, not reused.
  fs.rmSync(tmp, { force: true });
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

const codeSaved = (v) => Boolean(v.secret?.code || v.secret?.cvv);

/** A voucher as answers and pages show it, with no secret; a saved code typed into another field is masked. */
function view(v, all) {
  const codes = all.map((o) => o.secret?.code ?? "").filter((c) => c.length >= MASK_FROM).sort((a, b) => b.length - a.length);
  const mask = (text) => codes.reduce((t, code) => t.replaceAll(code, "…"), text);
  const [issuer, title] = [mask(v.issuer), mask(v.title)];
  const { id, value, balance, valid_until } = v;
  return {
    source: SOURCE,
    added_by_hand: true,
    id,
    item: `${issuer} · ${title}`,
    issuer,
    title,
    value,
    balance,
    balance_known: balance != null,
    valid_until,
    note: v.note === undefined ? undefined : mask(v.note),
    status: balance < value ? "partly_used" : "issued",
    code_saved: codeSaved(v),
  };
}

function find(vouchers, id) {
  const voucher = vouchers.find((v) => v.id === id);
  if (!voucher) throw new Error("No hand-added voucher has this id. my_vouchers lists them.");
  return voucher;
}

const money = (n) => (n == null ? undefined : cents(n));

/** The rules every saved voucher passes. Errors never repeat the text that was refused. */
function check(v) {
  if ([v.issuer, v.title, v.note ?? ""].some((text) => LONG_DIGITS.test(text))) {
    throw new Error("That looks like a card number. Type card numbers and codes on the vouchers page, not here. Nothing was saved.");
  }
  if (v.valid_until !== undefined && !realDate(v.valid_until)) throw new Error("valid_until is not a real date (YYYY-MM-DD).");
  if (v.balance > v.value) throw new Error(`The balance (${v.balance} ₪) can't be more than the value (${v.value} ₪).`);
}

/** Drops what is unknown, so the file holds only what was given. */
const compact = (v) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== null && x !== ""));

export function add({ issuer, title, value, balance, valid_until, note }) {
  const vouchers = load();
  const voucher = compact({
    id: `own:${crypto.randomBytes(6).toString("hex")}`,
    issuer,
    title,
    value: money(value),
    balance: money(balance ?? value),
    valid_until,
    note,
    added: israelDate(),
  });
  check(voucher);
  vouchers.push(voucher);
  write(vouchers);
  return view(voucher, vouchers);
}

/** A field left undefined stays; null clears it. spend takes from the balance as it is on disk now. */
export function update(id, { spend, ...changes }) {
  const vouchers = load();
  const old = find(vouchers, id);
  const given = Object.fromEntries(Object.entries(changes).filter(([, x]) => x !== undefined));
  if (spend === undefined && !Object.keys(given).length) throw new Error("Nothing to change.");
  const next = { ...old, ...given, ...("value" in given && { value: money(given.value) }), ...("balance" in given && { balance: money(given.balance) }) };
  if (spend !== undefined) {
    if ("balance" in given) throw new Error("Give spend or balance, not both.");
    if (old.balance === undefined) throw new Error("This voucher's balance is unknown; set balance first.");
    const spent = cents(spend);
    if (!(spent > 0)) throw new Error("spend must be at least 0.01 ₪.");
    if (spent > old.balance) throw new Error(`Only ${old.balance} ₪ is left on this voucher.`);
    next.balance = cents(old.balance - spent);
  }
  const voucher = compact(next);
  check(voucher);
  vouchers[vouchers.indexOf(old)] = voucher;
  write(vouchers);
  return view(voucher, vouchers);
}

export function remove(id) {
  const vouchers = load();
  const voucher = find(vouchers, id);
  const { item, code_saved } = view(voucher, vouchers);
  write(vouchers.filter((v) => v !== voucher));
  return { removed: { id, item }, code_was_saved: code_saved };
}

export function rows() {
  const vouchers = load();
  return vouchers.map((v) => view(v, vouchers));
}

/** Replaces the code and CVV. false when there is no such voucher. */
export function setSecret(id, { code, cvv }) {
  const vouchers = load();
  const voucher = vouchers.find((v) => v.id === id);
  if (!voucher) return false;
  const secret = compact({ code, cvv });
  if (Object.keys(secret).length) voucher.secret = secret;
  else delete voucher.secret;
  write(vouchers);
  return true;
}

export const deleteSecret = (id) => setSecret(id, {});

/** The code and CVV themselves: for the vouchers page only, never for a tool's answer or a log. */
export const secret = (id) => ({ ...load().find((v) => v.id === id)?.secret });
