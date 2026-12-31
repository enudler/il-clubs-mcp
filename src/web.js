import crypto from "node:crypto";
import * as own from "./own.js";
import { cents, israelDate } from "./rank.js";
import { readRefused, readSpent, writeRefused, writeSpent } from "./spent.js";
import { readBody } from "./util.js";

// The pages host serves /login (sign in to a club), /pay/<id> (approve one payment) and /vouchers (the codes of hand-added vouchers).
// It has no login of its own: it must sit behind an access proxy that admits only the owner.
export const LINK_TTL_MS = 10 * 60 * 1000;
const MAX_FORM = 4096;
const pending = new Map();
// What became of each link, for order_status; a day back.
const outcomes = new Map();
// The page a claimed link answers with: a second press or a reload sees how the payment went.
const results = new Map();
// Clubs with a charge under way: one at a time, so the same cart can't be paid twice.
const paying = new Set();
export const payInProgress = (source) => paying.has(source);
// Wrong codes allowed per club per day, so a CVV can't be guessed by asking for link after link.
const MAX_REFUSED = 5;

const env = () => process.env;
const baseUrl = () => env().CLUBS_PAY_URL?.replace(/\/+$/, "") ?? null;
export const pagesEnabled = () => Boolean(baseUrl());
export const payEnabled = () => env().CLUBS_ALLOW_PAY === "1" && pagesEnabled();
export const loginUrl = () => (pagesEnabled() ? `${baseUrl()}/login` : null);
export const vouchersUrl = () => (pagesEnabled() ? `${baseUrl()}/vouchers` : null);
// Unset or empty means the default. Anything else that is not a number of 0 or more is returned as `bad`.
function caps() {
  const limits = {};
  for (const [key, name, fallback] of [["order", "CLUBS_MAX_ORDER_ILS", 300], ["day", "CLUBS_MAX_DAY_ILS", 600]]) {
    const raw = env()[name] || String(fallback);
    const value = raw.trim() ? Number(raw) : NaN;
    if (!Number.isFinite(value) || value < 0) return { bad: name };
    limits[key] = value;
  }
  return limits;
}

/** order: { source, title, lines: [{ item, qty, pay }], total, code: { label, pattern }, ...whatever the source needs to pay } */
export function createPayLink(order) {
  if (paying.has(order.source)) throw new Error(`A payment on ${order.title} is still under way. Check it with order_status first.`);
  // A new link replaces the waiting ones for the same club.
  for (const [old, entry] of pending) {
    if (entry.order.source !== order.source) continue;
    pending.delete(old);
    settle(old, "replaced", "A newer pay link replaced this one.");
  }
  const id = crypto.randomBytes(16).toString("base64url");
  pending.set(id, { order, expires: Date.now() + LINK_TTL_MS });
  for (const [old, o] of outcomes) {
    if (Date.parse(o.created) > Date.now() - 86_400_000) continue;
    outcomes.delete(old);
    results.delete(old);
  }
  outcomes.set(id, { source: order.source, total: order.total, status: "waiting", created: new Date().toISOString() });
  return `${baseUrl()}/pay/${id}`;
}

const settle = (id, status, note) => Object.assign(outcomes.get(id) ?? {}, { status, ...(note && { note }), at: new Date().toISOString() });

export function payOutcome(id) {
  const outcome = outcomes.get(id);
  if (outcome?.status === "waiting" && !(pending.get(id)?.expires > Date.now())) outcome.status = "expired";
  return outcome && { ...outcome };
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(res, status, title, body) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(`<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{--ok:#0a7a3d;--bad:#b42318;--wait:#8a5a00;--line:#e4e4e7;--muted:#5f6368}
body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:30rem;margin:0 auto;padding:1.25rem 1rem 3rem;color:#18181b;background:#f6f6f7}
h1{font-size:1.4rem;margin:.25rem 0}h2{font-size:1.1rem;margin:0}p{margin:.5rem 0}
.lead{color:var(--muted);font-size:.9rem;margin:0 0 1rem}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:.75rem 0}
.card.wait{border-color:#e9c46a;box-shadow:0 0 0 3px #fdf3d7}
.head{display:flex;justify-content:space-between;align-items:center;gap:.5rem}
.chip{font-size:.8rem;padding:.15rem .6rem;border-radius:999px;white-space:nowrap}
.chip.ok,.msg.ok{background:#e7f6ec;color:var(--ok)}.chip.off{background:#f1f1f3;color:var(--muted)}
.chip.wait,.msg.info{background:#fdf3d7;color:var(--wait)}.chip.bad,.msg.bad{background:#fde8e7;color:var(--bad)}
.msg{padding:.5rem .7rem;border-radius:8px;font-size:.92rem}
.row{display:flex;gap:.5rem;margin-top:.7rem}.row input{flex:1;min-width:0}
input{font:inherit;font-size:1.05rem;padding:.55rem .7rem;border:1px solid #c9c9cf;border-radius:8px;box-sizing:border-box;width:100%}
button{font:inherit;padding:.55rem 1rem;border:0;border-radius:8px;background:var(--ok);color:#fff;cursor:pointer;white-space:nowrap}
.links{display:flex;gap:1.25rem;margin-top:.6rem}.links button{background:none;color:var(--muted);padding:0;text-decoration:underline;font-size:.88rem}
.links button.danger{color:var(--bad)}
details{margin-top:.6rem}summary{color:var(--muted);font-size:.88rem;cursor:pointer}
.code{letter-spacing:.3em;text-align:center}.code::placeholder{letter-spacing:normal}.wide{width:100%;margin-top:.8rem;padding:.75rem}
table{width:100%;border-collapse:collapse;margin:.5rem 0}td{padding:.45rem 0;border-bottom:1px solid var(--line)}td:last-child{text-align:left}
ol.note{padding-inline-start:1.2rem;margin:.5rem 0}.total td{font-weight:700;border:0}label{display:block;margin-top:.8rem;font-size:.95rem}
form.inline{display:inline;margin-inline-start:.6rem}button.link{background:none;color:var(--bad);padding:0;text-decoration:underline;font-size:.85rem}
fieldset{border:0;padding:0;margin:.8rem 0 0}legend{font-size:.95rem;padding:0}label.pick{margin-top:.4rem;display:flex;gap:.5rem;align-items:center}label.pick input{width:auto}.note{color:var(--muted);font-size:.88rem}</style></head><body>${body}</body></html>`);
}

function orderTable(order, removable = false) {
  const remove = (l) => (removable && l.line_id ? `<form method="post" class="inline"><input type="hidden" name="remove" value="${esc(l.line_id)}"><button class="link">להסיר</button></form>` : "");
  const rows = order.lines.map((l) => `<tr><td>${esc(l.item)} × ${esc(l.qty)}${remove(l)}</td><td>${esc(l.pay)} ₪</td></tr>`).join("");
  return `<h1>תשלום ב${esc(order.title)}</h1><table>${rows}<tr class="total"><td>סה"כ לחיוב</td><td>${esc(order.total)} ₪</td></tr></table>`;
}

const readForm = async (req) => new URLSearchParams(await readBody(req, MAX_FORM));

export function capProblem(total, today = israelDate()) {
  const { order, day, bad } = caps();
  if (bad) return `ההגדרה ${bad} לא תקינה (צריך מספר, 0 ומעלה), ולכן לא משלמים.`;
  // In agorot, so a cart summed to 300.00000000000006 is still 300.
  if (cents(total) > order) return `הסכום ${total} ₪ גבוה מהתקרה להזמנה אחת (${order} ₪).`;
  if (!Number.isFinite(total) || total < 0) return "הסכום להזמנה לא תקין, ולכן לא משלמים.";
  let spent;
  try {
    spent = readSpent(today);
  } catch (e) {
    console.error(`spent.json: ${e.message}`);
    return "לא ניתן לקרוא את רישום התשלומים היומי (spent.json בתיקיית הנתונים), ולכן לא משלמים. צריך לבדוק את הקובץ ואת שעון השרת; מחיקת הקובץ מאפסת את סכום היום.";
  }
  if (cents(spent + total) > day) return `התשלום יעבור את התקרה היומית (${day} ₪, כבר שולמו היום ${spent} ₪).`;
  return null;
}

// Counted before the club is called. No await between reading the total and writing it, so two payments can't both fit.
function reserve(total) {
  const day = israelDate();
  const problem = capProblem(total, day);
  if (problem) return { problem };
  try {
    writeSpent(day, cents(readSpent(day) + total));
  } catch (e) {
    console.error(`spent.json: ${e.message}`);
    return { problem: "לא ניתן לשמור את רישום התשלומים היומי (spent.json בתיקיית הנתונים), ולכן לא משלמים. צריך לבדוק הרשאות ומקום בדיסק." };
  }
  return { day };
}

// Only for a clear refusal. A new day has its own total, so there is nothing to take back from it.
// If this fails the amount stays counted, the safe side.
function release(day, total) {
  if (israelDate() !== day) return;
  try {
    writeSpent(day, cents(Math.max(0, readSpent(day) - total)));
  } catch (e) {
    console.error(`spent.json: ${e.message}`);
  }
}

function refusedProblem(source) {
  try {
    if ((readRefused(israelDate())[source] ?? 0) < MAX_REFUSED) return null;
    return `${MAX_REFUSED} תשלומים נדחו היום במועדון הזה, ולכן לא משלמים בו מכאן עד מחר.`;
  } catch (e) {
    console.error(`refused.json: ${e.message}`);
    return "לא ניתן לקרוא את רישום התשלומים שנדחו (refused.json בתיקיית הנתונים), ולכן לא משלמים.";
  }
}

function countRefused(source) {
  try {
    const day = israelDate();
    const counts = readRefused(day);
    writeRefused(day, { ...counts, [source]: (counts[source] ?? 0) + 1 });
  } catch (e) {
    console.error(`refused.json: ${e.message}`);
  }
}

const matches = (pattern, value) => !pattern || new RegExp(`^(?:${pattern})$`).test(value);

function loginSection(source, message) {
  const st = source.status();
  const next = source.pendingLogin?.();
  const hidden = (name, value) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
  const form = (action, inner, cls = "row") => `<form method="post" class="${cls}">${hidden("source", source.id)}${action ? hidden("action", action) : ""}${inner}</form>`;
  const input = (f, extra = "") =>
    `<input name="${esc(f.name)}" type="${esc(f.type ?? "text")}" aria-label="${esc(f.label)}" placeholder="${esc(f.label)}" autocomplete="${esc(f.autocomplete ?? "off")}"${f.inputmode ? ` inputmode="${esc(f.inputmode)}"` : ""}${f.pattern ? ` pattern="${esc(f.pattern)}"` : ""} required${extra}>`;
  const signIn = (label) => form("", `${source.loginFields.map((f) => input(f)).join("")}<button>${label}</button>`);
  const failed = st.login_failed && !message;

  const [chip, tone] = next
    ? ["מחכה לקוד", "wait"]
    : st.login_failed
      ? ["ההתחברות נכשלה", "bad"]
      : st.ready
        ? [`מחובר${st.who ? ` · ${st.who}` : ""}`, "ok"]
        : ["לא מחובר", "off"];
  const shown = message ?? (failed ? { text: st.login_failed, tone: "bad" } : null);

  let body;
  if (next) {
    body = `<p>${esc(next.prompt)}</p>${form("finish", `${input({ ...next.field, type: "text", inputmode: "numeric", autocomplete: "one-time-code" }, ' class="code" autofocus')}<button>${esc(next.finish)}</button>`)}
<details><summary>לא הגיע קוד? לשלוח שוב</summary>${signIn("לשלוח קוד")}</details>`;
  } else if (st.ready || st.login_failed) {
    const link = (action, label, cls = "") => form(action, `<button${cls ? ` class="${cls}"` : ""}>${label}</button>`, "");
    body = `<div class="links">${source.check ? link("check", "לבדוק את החיבור") : ""}${link("forget", "להתנתק ולמחוק מהשרת", "danger")}</div>
<details><summary>להתחבר מחדש</summary>${signIn("להתחבר")}</details>`;
  } else {
    body = signIn("להתחבר");
  }
  return `<section class="card${next ? " wait" : ""}"><div class="head"><h2>${esc(source.name)}</h2><span class="chip ${tone}">${esc(chip)}</span></div>
${shown?.text ? `<p class="msg ${shown.tone}">${esc(shown.text)}</p>` : ""}${body}</section>`;
}

function loginPage(res, status, sources, messages = {}) {
  const cards = sources.filter((s) => s.login).map((s) => loginSection(s, messages[s.id])).join("");
  return page(res, status, "התחברות למועדונים", `<h1>התחברות למועדונים</h1>
<p class="lead">אחרי "להתחבר" השרת פותח את אתר המועדון, והמועדון שולח לך קוד ב-SMS. זה לוקח עד דקה; ללחוץ פעם אחת. דבר לא נשמר בשרת אם ההתחברות נכשלת.</p>${cards}`);
}

async function handleLogin(req, res, sources) {
  if (req.method === "GET") return loginPage(res, 200, sources);
  const form = await readForm(req);
  const source = sources.find((s) => s.login && s.id === form.get("source"));
  if (!source) return void res.writeHead(400).end();
  const action = form.get("action");
  if (action === "forget") {
    source.logout();
    return loginPage(res, 200, sources, { [source.id]: { text: "נותקת, והפרטים נמחקו מהשרת.", tone: "info" } });
  }
  let run;
  if (action === "check" && source.check) run = () => source.check().then(({ who }) => `ההתחברות עובדת${who ? ` (${who})` : ""}.`);
  else if (action === "finish" && source.pendingLogin?.()) {
    const { field } = source.pendingLogin();
    const value = (form.get(field.name) ?? "").trim();
    if (!matches(field.pattern, value)) return loginPage(res, 400, sources, { [source.id]: { text: `${field.label}: לא בפורמט הנכון.`, tone: "bad" } });
    run = () => source.finishLogin({ [field.name]: value }).then(({ who }) => `התחברת${who ? ` כ${who}` : ""}.`);
  } else {
    const fields = Object.fromEntries(source.loginFields.map((f) => [f.name, (form.get(f.name) ?? "").trim()]));
    const bad = source.loginFields.find((f) => !fields[f.name] || !matches(f.pattern, fields[f.name]));
    if (bad) return loginPage(res, 400, sources, { [source.id]: { text: `${bad.label}: לא בפורמט הנכון.`, tone: "bad" } });
    run = () => source.login(fields).then(({ who, next }) => (next ? "" : `התחברת${who ? ` כ${who}` : ""}.`));
  }
  try {
    const text = await run();
    return loginPage(res, 200, sources, { [source.id]: { text, tone: "ok" } });
  } catch (e) {
    if (!e.refused) console.error(`login ${source.id}: ${e.name}: ${String(e.message).split("\n")[0].slice(0, 200)}`);
    const text = e.refused ? `לא הצליח: ${e.message}` : `לא התקבלה תשובה ברורה מהמועדון (${String(e.message).split("\n")[0].slice(0, 160)}). לא נשמר דבר.`;
    return loginPage(res, e.refused ? 401 : 500, sources, { [source.id]: { text, tone: "bad" } });
  }
}

async function handlePay(req, res, sources, id) {
  const entry = pending.get(id);
  if (!entry || Date.now() > entry.expires) {
    pending.delete(id);
    return showResult(res, id);
  }
  const { order } = entry;
  const source = sources.find((s) => s.id === order.source);
  if (req.method === "GET") {
    const only = order.cards?.length === 1 ? " checked" : "";
    const cards = (order.cards ?? [])
      .map((c) => `<label class="pick"><input type="radio" name="card" value="${esc(c.id)}" required${only}> ${esc(c.label)}</label>`)
      .join("");
    return page(res, 200, "תשלום", `<section class="card">${orderTable(order, Boolean(source?.removeFromCart))}<form method="post">${cards ? `<fieldset><legend>הכרטיס לחיוב</legend>${cards}</fieldset>` : ""}<label>${esc(order.code.label)}
<input class="code" name="code" type="password" inputmode="numeric" autocomplete="off" pattern="${esc(order.code.pattern)}" required autofocus></label>
<button class="wide">לשלם ${esc(order.total)} ₪</button></form><p class="note">הקוד נשלח ישר ל${esc(order.title)} ולא נשמר. אפשר לשלם פעם אחת בקישור הזה.</p></section>`);
  }
  const form = await readForm(req);
  if (form.has("remove") && source?.removeFromCart) {
    // The link stays: it now pays the cart as the club holds it after the removal, still capped at pay time.
    const said = (e) => (e.refused ? e.message : "לא התקבלה תשובה ברורה מהמועדון.");
    try {
      await source.removeFromCart(form.get("remove"));
    } catch (e) {
      return page(res, e.refused ? 409 : 500, "תשלום", `<h1>הפריט לא הוסר</h1><p>${esc(said(e))}</p><p><a href="">חזרה לתשלום</a></p>`);
    }
    try {
      entry.order = await source.preparePayment();
    } catch (e) {
      // A pay that claimed the link meanwhile owns its outcome.
      if (pending.delete(id)) settle(id, "emptied");
      return page(res, 200, "תשלום", `<h1>הפריט הוסר</h1><p>אין מה לשלם בקישור הזה. ${esc(said(e))}</p>`);
    }
    if (outcomes.has(id)) outcomes.get(id).total = entry.order.total;
    return void res.writeHead(303, { Location: `/pay/${id}` }).end();
  }
  const code = form.get("code")?.trim() ?? "";
  const card = form.get("card");
  if (!matches(order.code.pattern, code)) {
    return page(res, 400, "תשלום", `<h1>הקוד לא בפורמט הנכון</h1><p>${esc(order.code.label)}. <a href="">לנסות שוב</a></p>`);
  }
  if (order.cards && !order.cards.some((c) => c.id === card)) {
    return page(res, 400, "תשלום", `<h1>לא נבחר כרטיס</h1><p><a href="">לנסות שוב</a></p>`);
  }
  // Claimed here, with no await before pay() starts, so a double-click can't pay twice.
  if (!pending.delete(id)) return showResult(res, id);
  results.set(id, payOnce(id, source, order, code, card));
  return showResult(res, id);
}

async function showResult(res, id) {
  const result = results.get(id);
  if (!result) return page(res, 410, "תשלום", "<h1>הקישור לא בתוקף</h1><p>אם כבר שילמת בו, ההזמנה תופיע ב\"השוברים שלי\". אחרת, בקש קישור חדש.</p>");
  const [status, body] = await result;
  return page(res, status, "תשלום", body);
}

async function payOnce(id, source, order, code, card) {
  const held = paying.has(order.source)
    ? { problem: "תשלום אחר במועדון הזה עדיין מתבצע. לבדוק אותו לפני שמשלמים שוב." }
    : refusedProblem(order.source) ? { problem: refusedProblem(order.source) } : reserve(order.total);
  if (held.problem) {
    settle(id, "not_paid", held.problem);
    return [403, `<h1>לא שולם</h1><p>${esc(held.problem)}</p>`];
  }
  settle(id, "paying");
  paying.add(order.source);
  try {
    const result = await source.pay(order, code, card);
    settle(id, "paid", result.note);
    return [200, `<h1>שולם ✓</h1>${orderTable(order)}<p>${esc(result.note ?? "")}</p>`];
  } catch (e) {
    if (e.refused) {
      release(held.day, order.total);
      countRefused(order.source);
      const said = e.message.replaceAll(code, "…");
      settle(id, "not_paid", said);
      return [402, `<h1>לא שולם</h1><p>${esc(said)}</p>`];
    }
    settle(id, "unknown");
    console.error(`pay ${order.source}: ${e.name}`);
    return [500, `<h1>לא ידוע אם שולם</h1><p>לא התקבלה תשובה ברורה מ${esc(order.title)}. לפני שמנסים שוב, לבדוק ב"השוברים שלי" אם ההזמנה נקלטה.</p>`];
  } finally {
    paying.delete(order.source);
  }
}

function voucherSection(v) {
  const hidden = `<input type="hidden" name="id" value="${esc(v.id)}">`;
  const act = (action, label, cls = "") => `<form method="post">${hidden}<input type="hidden" name="action" value="${action}"><button${cls ? ` class="${cls}"` : ""}>${label}</button></form>`;
  const facts = [
    v.balance != null && `נותר ${v.balance} ₪`,
    v.value != null && `שווי ${v.value} ₪`,
    v.valid_until && `בתוקף עד ${v.valid_until.split("-").reverse().join("/")}`,
  ].filter(Boolean);
  const input = (name, label, extra) => `<input name="${name}" type="password" aria-label="${label}" placeholder="${label}" autocomplete="off" ${extra}>`;
  return `<section class="card"><div class="head"><h2>${esc(v.item)}</h2><span class="chip ${v.code_saved ? "ok" : "off"}">${v.code_saved ? "קוד שמור" : "אין קוד"}</span></div>
<p class="note">${esc(facts.join(" · "))}</p>
<form method="post" class="row">${hidden}<input type="hidden" name="action" value="save">${input("code", "קוד", 'maxlength="500"')}${input("cvv", "CVV", 'inputmode="numeric" pattern="\\d{3,8}" maxlength="8"')}<button>לשמור</button></form>
${v.code_saved ? `<div class="links">${act("show", "להציג את הקוד")}${act("delete", "למחוק את הקוד", "danger")}</div>` : ""}</section>`;
}

const back = '<p><a href="/vouchers">חזרה לשוברים</a></p>';

/** The one place a saved code or CVV leaves the store: action=show. A POST, so it stays out of URLs and history. */
async function handleVouchers(req, res) {
  const title = "השוברים שהוספתי";
  const fail = (status, text) => page(res, status, title, `<h1>${esc(text)}</h1>${back}`);
  try {
    if (req.method === "GET") {
      const cards = own.rows().map(voucherSection).join("");
      return page(res, 200, title, `<h1>${title}</h1>
<p class="lead">כאן מקלידים ורואים את הקוד וה-CVV. הם לא עוברים בצ'אט, ונשמרים בשרת בלי הצפנה. שמירה מחליפה את שני השדות.</p>${cards || "<p>עוד לא נוספו שוברים. אפשר להוסיף בצ'אט.</p>"}`);
    }
    const form = await readForm(req);
    const id = form.get("id");
    const voucher = own.rows().find((v) => v.id === id);
    const missing = () => fail(404, "השובר לא נמצא");
    if (!voucher) return missing();
    const action = form.get("action");
    if (action === "show") {
      const { code, cvv } = own.secret(id);
      const line = (label, value) => (value ? `<p>${label}: <b dir="ltr">${esc(value)}</b></p>` : "");
      return page(res, 200, title, `<section class="card"><h2>${esc(voucher.item)}</h2>${line("קוד", code) + line("CVV", cvv) || "<p>אין קוד שמור.</p>"}</section>${back}`);
    }
    if (action === "save") {
      const code = (form.get("code") ?? "").trim();
      const cvv = (form.get("cvv") ?? "").trim();
      if (!(code || cvv) || code.length > 500 || !matches("\\d{3,8}|", cvv)) return fail(400, "צריך קוד (עד 500 תווים) או CVV (3 עד 8 ספרות). לא נשמר דבר.");
      if (!own.setSecret(id, { code, cvv })) return missing();
    } else if (action === "delete") {
      if (!own.deleteSecret(id)) return missing();
    } else return fail(400, "פעולה לא מוכרת");
    res.writeHead(303, { Location: "/vouchers", "Cache-Control": "no-store" }).end();
  } catch (e) {
    if (!e.damaged) throw e;
    return page(res, 500, title, `<h1>קובץ השוברים פגום</h1><p class="msg bad" dir="ltr">${esc(e.message)}</p>`);
  }
}

export function createWebHandler(sources) {
  const { origin, host } = new URL(baseUrl());
  // The configured address or this machine's own. A rebound DNS name carries neither.
  const ours = (asked) => asked === host || /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(asked ?? "");
  return async (req, res) => {
    try {
      if (!ours(req.headers.host)) return void res.writeHead(403).end();
      const path = req.url.split("?")[0];
      const payId = path.match(/^\/pay\/([\w-]{20,30})$/)?.[1];
      if (path !== "/login" && path !== "/vouchers" && !payId) return void res.writeHead(404).end();
      if (req.method !== "GET" && req.method !== "POST") return void res.writeHead(405, { Allow: "GET, POST" }).end();
      if (req.method === "POST" && req.headers.origin && req.headers.origin !== origin) return void res.writeHead(403).end();
      if (payId) return await handlePay(req, res, sources, payId);
      return path === "/vouchers" ? await handleVouchers(req, res) : await handleLogin(req, res, sources);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500).end();
    }
  };
}
