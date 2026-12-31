import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { dealsOf } from "./deals.js";
import * as own from "./own.js";
import { bySaving, cents, correctName, daysAgo, holdsAllWords, israelDate, MATCH, productOf, rank, relevance, sameProduct, terms, unavailable } from "./rank.js";
import { capProblem, createPayLink, LINK_TTL_MS, loginUrl, payEnabled, payOutcome, vouchersUrl } from "./web.js";
import * as htzone from "./sources/htzone.js";
import { behatsdaa, beyachad } from "./sources/nofshonit.js";
import { pais, yours } from "./sources/finiti.js";
import { cal, diners } from "./sources/cal.js";
import * as hot from "./sources/hot.js";
import * as leumi from "./sources/leumi.js";
import * as max from "./sources/max.js";
import { amex, isracard, isracardTop, powercard } from "./sources/style.js";

export const SOURCES = [behatsdaa, beyachad, pais, yours, htzone, cal, diners, leumi, max, hot, isracard, isracardTop, amex, powercard];
const SOURCE_TIMEOUT_MS = 45_000;
const PROBE_TIMEOUT_MS = 20_000;
const MAX_OFFERS = 40;
const PER_SOURCE = 12;
const MAX_CONDITIONAL = 5;

const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 1) }] });
const wrap = (fn) => async (args) => {
  try {
    return text(await fn(args));
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: String(e?.message ?? e) }] };
  }
};

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000}s`)), ms)))]).finally(() =>
    clearTimeout(timer),
  );
}

/**
 * The offers whose conditional price beats the best price everyone gets, best first. "Beats" compares like with like:
 * a price for at least the same value; with none, the same share of the value; with no value, the price itself.
 */
function ifYouQualify(pool, maxPay) {
  const ordinary = pool.filter((o) => o.pay > 0 && !unavailable(o));
  const lowest = (prices) => Math.min(Infinity, ...prices);
  // A doubtful list price says nothing about what the offer is worth.
  const value = (o) => (o.saving_doubtful ? null : o.gets);
  const beats = (c) => {
    const same = ordinary.filter((o) => (o.units ?? 1) === (c.units ?? 1));
    if (!value(c)) return c.bonus_pay < lowest(same.map((o) => o.pay));
    const valued = same.filter((o) => value(o) > 0);
    const covering = valued.filter((o) => o.gets >= c.gets);
    return covering.length ? c.bonus_pay < lowest(covering.map((o) => o.pay)) : c.bonus_pay / c.gets < lowest(valued.map((o) => o.pay / o.gets));
  };
  const ratio = (o) => (value(o) ? o.bonus_pay / o.gets : Number.MAX_VALUE);
  return pool
    .filter((o) => o.bonus_pay != null && !unavailable(o) && (maxPay == null || o.bonus_pay <= maxPay) && beats(o))
    .sort((a, b) => MATCH.indexOf(b.match ?? "") - MATCH.indexOf(a.match ?? "") || ratio(a) - ratio(b) || a.bonus_pay - b.bonus_pay);
}

// An offer carrying any of these is personal or conditional, so it is never taken as identical to another.
const OWN_FIELDS = ["account", "limits", "quota", "bonus_pay", "bonus_condition"];

/** The same voucher or product sold by several stores becomes its best ranked offer, with every store's link under stores. */
function groupStores(pool) {
  const entries = [];
  const byKey = new Map();
  for (const o of pool) {
    const product = productOf(o);
    const entry = { offer: o, rows: [o], product };
    if (o.pay == null || o.gets == null || OWN_FIELDS.some((f) => o[f] != null)) {
      entries.push(entry);
      continue;
    }
    const key = JSON.stringify([product.brand, o.pay, o.gets, o.in_stock, terms(o)]);
    if (!byKey.has(key)) byKey.set(key, []);
    // Two rows of one store may differ in ways its text doesn't show.
    const twin = byKey.get(key).find((e) => !e.rows.some((r) => r.source === o.source) && sameProduct(e.product, product));
    if (twin) twin.rows.push(o);
    else {
      entries.push(entry);
      byKey.get(key).push(entry);
    }
  }
  return entries.map(({ offer, rows }) => (rows.length > 1 ? { ...offer, stores: rows.map(({ source, offer_id, url }) => ({ source, offer_id, url })) } : offer));
}

/**
 * One product number at different prices: the cheapest takes the first of the places those offers hold, even where a
 * higher list price gave a dearer one the bigger saving. Only offers of one match tier and availability trade places.
 */
function cheapestFirst(offers) {
  const out = [...offers];
  const products = out.map(productOf);
  const same = (i, j) =>
    out[j].pay != null && out[j].match === out[i].match && unavailable(out[j]) === unavailable(out[i]) && sameProduct(products[i], products[j]);
  const placed = new Set();
  for (let i = 0; i < out.length; i++) {
    if (placed.has(i) || out[i].pay == null || !products[i].numbers.size) continue;
    const places = [i];
    for (let j = i + 1; j < out.length; j++) if (!placed.has(j) && same(i, j)) places.push(j);
    const sorted = places.map((k) => [out[k], products[k]]).sort(([a], [b]) => a.pay - b.pay);
    places.forEach((k, n) => {
      [out[k], products[k]] = sorted[n];
      placed.add(k);
    });
  }
  return out;
}

export async function find({ need, max_pay, min_match = "title" }, sources = SOURCES) {
  const started = Date.now();
  const took_ms = {};
  const ask = (asked, query, ms) =>
    Promise.allSettled(asked.map((s) => withTimeout(s.search(query), ms).finally(() => (took_ms[s.name] = Date.now() - started))));
  const bestTier = (answers, query) => answers.flatMap((r) => r.value ?? []).reduce((max, o) => Math.max(max, relevance(o, query)), 0);
  // The words as typed come first: a real word that finds something is never replaced. Only when nothing has them in its
  // title or brand, not even all of them apart, the sources that answered are asked once more for the corrected name, in
  // the time the call has left.
  let results = await ask(sources, need, SOURCE_TIMEOUT_MS);
  let used, unsearched;
  const other = correctName(need);
  const typed = other ? bestTier(results, need) : 0;
  // All the typed words in one title and brand, in any order, also count as found.
  const found = () => results.some((r) => r.value?.some((o) => holdsAllWords(o, need)));
  if (other && typed < MATCH.indexOf("title") && !found()) {
    const left = Math.floor((SOURCE_TIMEOUT_MS - (Date.now() - started)) / 1000) * 1000;
    const again = sources.filter((_, i) => results[i].status === "fulfilled");
    const second = left > 0 ? await ask(again, other, left) : [];
    if (bestTier(second, other) > typed) {
      used = other;
      results = results.map((r, i) => second[again.indexOf(sources[i])] ?? r);
    } else if (left <= 0 || second.some((r) => r.status === "rejected")) unsearched = other;
  }
  const query = used ?? need;
  const skipped = [];
  const offers = results.flatMap((r, i) => {
    if (r.status === "fulfilled") return r.value;
    const kind = r.reason?.kind;
    skipped.push({ source: sources[i].name, reason: r.reason?.message ?? String(r.reason), ...(kind && { kind }), ...((kind === "expired" || kind === "signed_out") && { login_url: loginUrl() }) });
    return [];
  });
  const ranked = rank(offers, max_pay, query);
  const named = ranked.filter((o) => o.match);
  const weakest = min_match === "any" ? "details" : min_match;
  const wanted = named.filter((o) => MATCH.indexOf(o.match) >= MATCH.indexOf(weakest));
  // Nothing to show while offers name the query in their details: better those than an empty answer.
  const detailsOnly = !wanted.length && named.length > 0 && named.every((o) => o.match === "details");
  const pool = detailsOnly ? named : named.length ? wanted : ranked;
  const conditional = ifYouQualify(pool, max_pay);
  const best = conditional.slice(0, MAX_CONDITIONAL);
  const perSource = {};
  const shown = [];
  const cutBySource = {};
  let cutTotal = 0;
  for (const o of cheapestFirst(groupStores(pool))) {
    if (shown.length < MAX_OFFERS && (perSource[o.source] ?? 0) < PER_SOURCE) {
      perSource[o.source] = (perSource[o.source] ?? 0) + 1;
      shown.push(o);
    } else {
      cutBySource[o.source] = (cutBySource[o.source] ?? 0) + 1;
      cutTotal++;
    }
  }
  const sourceLimits = results.flatMap((r, i) => (r.value?.cut ? [{ source: sources[i].name, limit: r.value.cut }] : []));
  remember([...shown, ...shown.flatMap((o) => o.stores ?? []), ...best]);
  const notes = [];
  if (used) notes.push(`Searched for "${used}" instead of "${need}"; tell the user.`);
  else if (unsearched) notes.push(`"${need}" may be a typo of "${unsearched}", which could not be searched on every source; tell the user, and search it if they meant it.`);
  if (detailsOnly) {
    notes.push(
      pool.some((o) => holdsAllWords(o, query))
        ? "No offer has the query as written in its title; these have all its words."
        : "No offer names the query in its title; these name it only in their details.",
    );
  } else if (!named.length && ranked.length) notes.push("No offer names the query; these are the sites' own loose matches.");
  else if (named.length > wanted.length) notes.push(`${named.length - wanted.length} weaker matches left out; min_match: "any" shows them.`);
  const bySource = Object.entries(cutBySource).map(([source, n]) => `${source} ${n}`).join(", ");
  if (cutTotal) notes.push(`${cutTotal} offers left out by the limits of ${PER_SOURCE} per source and ${MAX_OFFERS} in total: ${bySource}.`);
  for (const { source, limit } of sourceLimits) notes.push(`${source} reached its own limit (${limit}).`);
  const marked = shown.filter((o) => o.max_pay_needs_condition).length;
  if (marked) notes.push(`${marked} offers are within max_pay only at their conditional price (max_pay_needs_condition).`);
  if (conditional.length > best.length) notes.push(`${conditional.length - best.length} more conditional offers not listed in best_if_you_qualify.`);
  const note = notes.join(" ");
  // A source with an old catalog says so even when none of its offers matched.
  const warnings = sources.flatMap((s) => {
    const warning = s.warning?.();
    return warning ? [{ source: s.name, ...warning }] : [];
  });
  return {
    need,
    ...(used && { used_name: used }),
    offers: shown,
    ...(best.length && { best_if_you_qualify: best }),
    ...(cutTotal && { left_out: { total: cutTotal, by_source: cutBySource } }),
    ...(sourceLimits.length && { source_limits: sourceLimits }),
    ...(note && { note }),
    ...(warnings.length && { warnings }),
    skipped,
    took_ms,
  };
}

const OPEN = new Set(["issued", "partly_used", "pending"]);
const KEEP = { open: (s) => OPEN.has(s), used: (s) => s === "used", all: () => true };
const lastDay = (r) => r.event_date ?? r.valid_until;
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const NO_BALANCE = [
  [/carrefour|קרפור|power ?gift/i, "Its issuer shows the balance only on Multipass's page, behind a CAPTCHA or an SMS code."],
  [/תן ביס|10bis/i, "A 10bis code is used once, in full, in the 10bis app."],
  [/רולדין|roladin/i, "A voucher for one item has no balance: it is used or not."],
];

/** A source's error row always stays. */
export function tidyVouchers(rows, { status = "open", expiring_within_days: days, brand, since, until: to } = {}, today = israelDate()) {
  const merged = new Map();
  for (const row of rows) {
    if (row.error) {
      merged.set(Symbol(), row);
      continue;
    }
    const r = { ...row };
    if (OPEN.has(r.status) && lastDay(r) < today) r.status = "expired";
    if (r.balance === 0) r.status = "used";
    if (r.code && r.balance_known === false) r.balance_reason = NO_BALANCE.find(([re]) => re.test(r.item))?.[1] ?? "The club doesn't report a balance.";
    const { quantity = 1, paid, club_status, ...rest } = r;
    const key = JSON.stringify(rest);
    const seen = merged.get(key);
    if (seen) {
      seen.quantity += quantity;
      seen.paid = (seen.paid ?? 0) + (paid ?? 0);
    } else merged.set(key, { ...r, quantity });
  }
  const until = days == null ? null : new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
  return [...merged.values()].filter(
    (r) =>
      r.error ||
      (KEEP[status](r.status) &&
        (!until || (lastDay(r) >= today && lastDay(r) <= until)) &&
        (!since || r.ordered >= since) &&
        (!to || r.ordered <= to) &&
        (!brand || relevance({ title: r.item }, brand) > 0)),
  );
}

/** Every picked club's rows; a club that fails gives one row with its error, never an empty one. */
async function settledRows(picked, ask) {
  const results = await Promise.allSettled(picked.map(async (s) => ask(s)));
  return results.flatMap((r, i) => (r.status === "fulfilled" ? r.value : [{ source: picked[i].name, error: r.reason?.message || String(r.reason) }]));
}

/** Rows from every club that has `method`, or from one. */
const clubRows = (method, sourceId, ...args) =>
  settledRows(SOURCES.filter((s) => s[method] && (!sourceId || s.id === sourceId)), (s) => s[method](...args));

/** The hand-added vouchers; a damaged file gives one row with its error, so it hides no club's vouchers and is not silent. */
function ownRows() {
  try {
    return own.rows();
  } catch (e) {
    return [{ source: own.SOURCE, error: e.message }];
  }
}

/** A hand-added voucher with the status the lists give it. */
const listed = (voucher) => tidyVouchers([voucher], { status: "all" })[0];

/** Open vouchers due within `days` on every club and among the hand-added ones, soonest first, with all their fields (codes too): behind `expiring` and the reminder. */
export async function dueRows(days, { sources = SOURCES, today, timeoutMs } = {}) {
  const rows = await settledRows(sources.filter((s) => s.vouchers), (s) => (timeoutMs ? withTimeout(s.vouchers(), timeoutMs) : s.vouchers()));
  return tidyVouchers([...rows, ...ownRows()], { expiring_within_days: days }, today).sort((a, b) => String(lastDay(a)).localeCompare(String(lastDay(b))));
}

const byId = (id) => SOURCES.find((s) => s.id === id);
const sourceOf = (offerId) => SOURCES.find((s) => offerId.startsWith(`${s.id}:`));
const sourceIds = SOURCES.map((s) => s.id);
const noCart = (source) => ({ unsupported: true, note: `${source.name} has no cart here: its offers are bought on its own site.` });
// ponytail: links of recently shown offers (cleared past 5,000), so buy can hand back the page of a store that sells only on its site
const offerUrls = new Map();
function remember(offers) {
  if (offerUrls.size > 5000) offerUrls.clear();
  for (const o of offers) if (o.offer_id && o.url) offerUrls.set(o.offer_id, o.url);
}

export function createServer() {
  const server = new McpServer({ name: "il-clubs", version: "0.1.0" });

  server.tool(
    "find_offers",
    "Find the cheapest way to get something through the user's Israeli consumer clubs and coupon sites (בהצדעה, ביחד בשבילך, פיס פלוס, שלך, הייטקזון, מועדון הוט, and the public stores of כאל, דיינרס, לאומי בונוס, max, ישראכרט, ישראכרט TOP, אמריקן אקספרס and PowerCard, where buying may need a PowerCard card). " +
      "Search by shop or product name, in Hebrew or English, e.g. 'שופרסל', 'סינמה סיטי', 'wolt'. The words are searched as typed; only when no offer has all of them in its title and brand, a name one typo away from a known shop is searched too. used_name then says which name the offers are for (need keeps what was typed), so tell the user. Only offers that name it come back, best match first " +
      "(match: brand, title or details; min_match picks how close; if only details name it, those come back even so, and if nothing names it, the sites' own matches, both with a note), then by saving_pct (1 - pay/gets; over 75% with no value stated in the text it is saving_doubtful and counts as unknown), then by price; sold out (in_stock: false) or used-up quota (quota.remaining 0) go last. " +
      "With no price at all, a discount the text states for everyone ('19% הנחה', not 'עד', and no condition anywhere in the text) is the saving_pct, marked saving_percent_only. " +
      "gets is the face value; gets_estimated: true means it was taken from the same product or ticket type of the same brand. " +
      "Terms read from the offer's own words, when it states them: units and pay_per_person (couple and family packages), weekend_ok, holidays_ok, valid_days, redeem (box_office, online_seat, app), " +
      "extra_fees, exclusions, min_spend (the smallest purchase it needs), counts_toward_quota. Club offers carry account; בהצדעה and ביחד בשבילך ones also limits, offer_expires and quota {limit, used_this_month, remaining, resets_at}; Leumi offers bonus_pay, the price within the Leumi card's monthly bonus; HOT offers bonus_pay, the הוטיותר price only for members who meet the HOT card spending condition (pay is then unknown). " +
      "bonus_condition says in words what a conditional price depends on; Hitechzone offers have one for a status discount, and with no price shown their bonus_pay is computed from gets (bonus_pay_estimated: true). Conditional prices never change the order. " +
      "best_if_you_qualify lists up to 5 conditional prices that beat what everyone pays: offer them, with their condition. max_pay is held against bonus_pay when there is one; max_pay_needs_condition: true marks an offer that fits only there. " +
      "The same voucher from several stores is one offer, with each store's offer_id and url under stores. One product number at different prices stays separate, cheapest first. " +
      `At most ${PER_SOURCE} offers per source and ${MAX_OFFERS} in all: left_out counts the rest. source_limits names sources that stopped at their own limit, and limits_loaded: false marks an offer whose purchase limits were not read. ` +
      "Read limits before recommending one. took_ms is each source's answer time. Sources that failed or are signed out are listed under skipped. warnings names a source whose catalog is more than 3 days old, with its catalog_date: tell the user about it.",
    {
      need: z.string().min(2).describe("What the user wants, in Hebrew when possible"),
      max_pay: z.number().positive().optional(),
      min_match: z.enum(["brand", "title", "any"]).default("title").describe("brand: only offers of that brand; any: also offers that name it only in their details"),
    },
    { readOnlyHint: true },
    wrap(find),
  );

  server.tool(
    "status",
    "Which clubs and coupon sites are ready. Each club with a sign-in is checked live: session is ok, signed_out, expired (the user signs in again at login_url), " +
      "blocked (the site's bot wall answered; try later) or error. catalog.note, when present, says the source's catalog is old: tell the user. Never ask for passwords or codes in the chat.",
    {},
    { readOnlyHint: true },
    wrap(async () => {
      const checked_at = new Date().toISOString();
      const entries = await Promise.all(
        SOURCES.map(async (s) => {
          const live = s.probe && (await withTimeout(s.probe(), PROBE_TIMEOUT_MS).catch((e) => ({ session: "error", reason: e.message })));
          return [s.name, { ...s.status(), ...(live && { ...live, signed_in: live.session === "ok", checked_at }) }];
        }),
      );
      return { sources: Object.fromEntries(entries), login_url: loginUrl() };
    }),
  );

  server.tool(
    "get_cart",
    "The user's live cart on a club: lines (line_id, item, qty, pay), total, and the account it belongs to. The pay link pays the whole cart. " +
      "Lines marked pay_on_site (event seats, shipped goods) can only be paid on the club's site.",
    { source: z.enum(sourceIds) },
    { readOnlyHint: true },
    wrap(async ({ source: sourceId }) => {
      const source = byId(sourceId);
      return source.cart ? source.cart() : noCart(source);
    }),
  );

  server.tool(
    "remove_from_cart",
    "Removes a line from the user's cart on a club, or lowers its quantity by qty, and returns the cart as it is now.",
    {
      source: z.enum(sourceIds),
      line_id: z.string().describe("line_id from get_cart, or the offer_id that was bought"),
      qty: z.number().int().min(1).optional().describe("how many to take off; omit to remove the line"),
    },
    { destructiveHint: true },
    wrap(async ({ source: sourceId, line_id, qty }) => {
      const source = byId(sourceId);
      return source.removeFromCart ? source.removeFromCart(line_id, qty) : noCart(source);
    }),
  );

  server.tool(
    "clear_cart",
    "Empties the user's cart on a club and returns what was removed. Event seats and shipped goods stay; remove those by line_id.",
    { source: z.enum(sourceIds) },
    { destructiveHint: true },
    wrap(async ({ source: sourceId }) => {
      const source = byId(sourceId);
      return source.clearCart ? source.clearCart() : noCart(source);
    }),
  );

  server.tool(
    "buy",
    "Buy an offer from find_offers, after the user picked it. Puts it in the user's cart on that club and returns pay_link: a one-time page where the user checks the cart " +
      "picks the saved card where the club has several, and types the club's payment code (quick code or CVV) themselves. Give the user the link; never ask for the code in the chat. Nothing is paid until they press pay there. " +
      "By default (only: true) the rest of the club cart is removed first, so the link pays this item alone; the answer lists what was removed. " +
      "If the offer has several variants, it returns them to choose from. Sources without cart support return the page to buy on (pay_here). " +
      "When a link expired or a payment was refused, call again with only `source` (no offer_id) for a new link to the cart as it is, without adding or removing anything.",
    {
      offer_id: z.string().optional().describe("offer_id from find_offers; omit it to re-link the cart as it is"),
      qty: z.number().int().min(1).max(10).default(1),
      only: z.boolean().default(true).describe("false keeps what is already in the club cart, and the link pays all of it"),
      source: z.enum(SOURCES.filter((s) => s.pay).map((s) => s.id)).optional().describe("only with no offer_id"),
    },
    wrap(async ({ offer_id, qty, only, source: sourceId }) => {
      const source = offer_id ? sourceOf(offer_id) : byId(sourceId);
      if (!source) throw new Error(offer_id ? `Unknown offer_id "${offer_id}". Use find_offers first.` : "Give offer_id, or source to re-link the cart.");
      if (!source.addToCart) return { added: false, pay_here: offerUrls.get(offer_id) ?? null, note: `${source.name} sells only on its own site: the user buys it there (pay_here), signed in there.` };
      const added = offer_id ? await source.addToCart(offer_id, qty, { only }) : { added: false, relink: true };
      if ((offer_id && !added.added) || !source.pay || !payEnabled()) return added;
      const order = await source.preparePayment();
      const overCap = capProblem(order.total);
      if (overCap) return { ...added, pay_link: null, note: [added.note, `${overCap} Pay on the club's site instead.`].filter(Boolean).join(" ") };
      return {
        ...added,
        cart: order.lines.map(({ line_id, item, qty: n, pay }) => ({ line_id, item, qty: n, pay })),
        ...(added.line_id && { cart_had_other_items: order.lines.some((l) => l.line_id !== added.line_id) }),
        total: order.total,
        pay_link: createPayLink(order),
        expires_at: new Date(Date.now() + LINK_TTL_MS).toISOString(),
        note: [added.note, "The whole cart above gets paid. Send the user the link; it works once, until expires_at. They type their code there, not here."].filter(Boolean).join(" "),
      };
    }),
  );

  server.tool(
    "my_vouchers",
    "Vouchers the user bought on their clubs in the last year, read live from each club: codes, links, value, expiry. " +
      "status is issued, partly_used, pending (a booking not yet issued), used, expired or cancelled; status: open (the default) brings the first three. " +
      "A code the club recorded as redeemed (redeemed_on) is used. Identical rows are merged with their quantity. " +
      "balance_known: false means nobody reports what is left; balance_reason says why. " +
      "type member_card_load: loaded on the member's club card, so there is no code; type booking: a hotel stay, with check_in, check_out and cancel_by. " +
      "Also lists the gift cards and vouchers the user added by hand (added_by_hand: true; source: \"own\" lists only those). Their codes are never returned, only code_saved; the user reads them at code_url. since and until leave them out. " +
      "For what was bought and spent, use orders.",
    {
      source: z.enum([...SOURCES.filter((s) => s.vouchers).map((s) => s.id), "own"]).optional(),
      status: z.enum(["open", "used", "all"]).default("open"),
      since: DATE.optional().describe("ordered on or after"),
      until: DATE.optional().describe("ordered on or before"),
      expiring_within_days: z.number().int().min(0).max(3650).optional(),
      brand: z.string().optional().describe("only vouchers whose name holds it, e.g. 'תן ביס'"),
    },
    { readOnlyHint: true },
    wrap(async ({ source, ...filters }) => {
      const rows = await clubRows("vouchers", source);
      if (!source || source === "own") rows.push(...ownRows().map((r) => (r.error ? r : { ...r, code_url: vouchersUrl() })));
      return tidyVouchers(rows, filters);
    }),
  );

  server.tool(
    "expiring",
    "Open vouchers, tickets and bookings on the user's clubs that expire or take place within `days`, soonest first, without their codes: for reminders. Includes the vouchers added by hand (added_by_hand: true) that have a date. It reads every club live, like my_vouchers, so call it at most once a day.",
    { days: z.number().int().min(1).max(365).default(30) },
    { readOnlyHint: true },
    wrap(async ({ days }) =>
      (await dueRows(days)).map(({ source, account, item, quantity, type, valid_until, event_date, status, added_by_hand, error }) => ({ source, account, item, quantity, type, valid_until, event_date, status, added_by_hand, error })),
    ),
  );

  const HAND_ONLY = "Acts only on vouchers added by hand, never on club ones. Never ask for or put a code, CVV or card number in any field: the user types it at code_url. ";
  const issuer = z.string().trim().min(1).max(80).describe("shop, chain or card company, e.g. 'BuyMe'");
  const title = z.string().trim().min(1).max(120);
  const value = z.number().positive().max(own.MAX_ILS).describe("face value in ILS");
  const balance = z.number().min(0).max(own.MAX_ILS).describe("what is left, in ILS");
  const note = z.string().trim().max(500);

  server.tool(
    "add_voucher",
    "Add a gift card or voucher the user got elsewhere (from work, friends, a card company), so my_vouchers and expiring list it. " + HAND_ONLY,
    { issuer, title, value: value.optional(), balance: balance.optional().describe("what is left, in ILS; default: value"), valid_until: DATE.optional().describe("last day it can be used"), note: note.optional() },
    { destructiveHint: false },
    wrap(async (fields) => {
      const voucher = listed(own.add(fields));
      const code_url = vouchersUrl();
      return {
        voucher,
        code_url,
        note: code_url ? "To save its code or CVV, the user types it at code_url, never here." : "A code or CVV can be saved only on the hosted server's vouchers page. Never ask for it here.",
      };
    }),
  );

  server.tool(
    "update_voucher",
    "Change a voucher added by hand. After using part of it, give spend (the amount used) to lower the balance; balance sets what is left outright. null clears value, balance, valid_until or note. " + HAND_ONLY,
    {
      id: z.string().describe("id from my_vouchers"),
      issuer: issuer.optional(),
      title: title.optional(),
      value: value.nullable().optional(),
      balance: balance.nullable().optional(),
      valid_until: DATE.nullable().optional(),
      note: note.nullable().optional(),
      spend: z.number().positive().max(own.MAX_ILS).optional().describe("ILS just used; not together with balance"),
    },
    { destructiveHint: true },
    wrap(async ({ id, ...changes }) => ({ voucher: listed(own.update(id, changes)), code_url: vouchersUrl() })),
  );

  server.tool(
    "remove_voucher",
    "Remove a voucher added by hand, only when the user asked: it also deletes its saved code for good. " + HAND_ONLY,
    { id: z.string().describe("id from my_vouchers") },
    { destructiveHint: true },
    wrap(async ({ id }) => own.remove(id)),
  );

  server.tool(
    "deals",
    "The deals each club and card store lists now, without a search: the home-page sections of בהצדעה, ביחד בשבילך (e.g. 'מבצעי החודש- חדש על המדף') and לאומי בונוס, " +
      "the categories of the ישראכרט, ישראכרט TOP, אמריקן אקספרס and PowerCard stores (e.g. 'חדש במועדון'), the home-page sections of מועדון הוט, the whole catalog of פיס פלוס, כאל and דיינרס. " +
      "first_seen is the day this server first saw the deal (null: listed before tracking began); new: true when that is within `days`. " +
      "New first, then by saving. The server re-reads each club on a timer, so new deals show up on their own. Buy one with its offer_id like any find_offers result. " +
      "checked_at is when the club's list was read; for פיס פלוס, when its oldest prices were read. warning, when present, says those are more than 3 days old, with catalog_date: tell the user.",
    {
      source: z.enum(SOURCES.filter((s) => s.deals).map((s) => s.id)).optional(),
      section: z.string().optional().describe("only sections whose name holds it, e.g. 'מבצעי החודש'"),
      days: z.number().int().min(1).max(90).default(7),
      only_new: z.boolean().default(false),
      limit: z.number().int().min(1).max(200).default(20).describe("most deals per club"),
    },
    { readOnlyHint: true },
    wrap(async ({ source, section, days, only_new, limit }) => {
      const since = daysAgo(days);
      const shape = (s, { checked_at, deals }) => {
        const all = deals.map((d) => ({ ...d, new: d.first_seen != null && d.first_seen >= since }));
        const sections = {};
        for (const name of all.flatMap((d) => d.sections)) sections[name] = (sections[name] ?? 0) + 1;
        const shown = all
          .filter((d) => (!section || d.sections.some((name) => name.includes(section))) && (!only_new || d.new))
          .sort((a, b) => b.new - a.new || (b.first_seen ?? "").localeCompare(a.first_seen ?? "") || bySaving(a, b))
          .slice(0, limit);
        remember(shown);
        // By the age of the listed prices, not of the cache now: a listing is reused for a day.
        const warning = s.warning?.({ refreshed: checked_at });
        return { source: s.name, checked_at, ...(warning && { warning }), total: all.length, new: all.filter((d) => d.new).length, sections, deals: shown };
      };
      const picked = SOURCES.filter((s) => s.deals && (!source || s.id === source));
      return Promise.all(picked.map((s) => withTimeout(dealsOf(s), SOURCE_TIMEOUT_MS).then((r) => shape(s, r), (e) => ({ source: s.name, error: e.message }))));
    }),
  );

  server.tool(
    "orders",
    "What the user bought on their clubs and paid, one row per order, newest first, with totals per club and overall (cancelled orders not counted). Reads every club live.",
    { since: DATE.optional().describe("default: 30 days ago"), source: z.enum(SOURCES.filter((s) => s.orders).map((s) => s.id)).optional() },
    { readOnlyHint: true },
    wrap(async ({ since = daysAgo(30), source }) => {
      const rows = await clubRows("orders", source, since);
      const orders = rows.filter((r) => !r.error).sort((a, b) => String(b.ordered).localeCompare(String(a.ordered)));
      const skipped = rows.filter((r) => r.error);
      const totals = {};
      for (const o of orders.filter((o) => o.status !== "cancelled")) {
        const t = (totals[o.source] ??= { orders: 0, paid: 0 });
        t.orders++;
        t.paid = cents(t.paid + (o.paid ?? 0));
      }
      return { since, orders, totals, total_paid: cents(Object.values(totals).reduce((sum, t) => sum + t.paid, 0)), skipped };
    }),
  );

  server.tool(
    "order_status",
    "What happened to a pay link from buy: waiting (not paid yet), paying, paid, not_paid (refused; nothing was charged), unknown (no clear answer: check before paying again), " +
      "expired, emptied (the cart was emptied on the page) or not_found (forgotten after a day or a restart). When paid or unknown, also the club's vouchers ordered since the link was made, with their codes. " +
      "Or give source and order (from my_vouchers or orders) to read that order's status and vouchers. It reads the club live: call it once after the user says they paid, not in a loop.",
    { pay_link: z.string().optional(), source: z.enum(SOURCES.filter((s) => s.vouchers).map((s) => s.id)).optional(), order: z.string().optional() },
    { readOnlyHint: true },
    wrap(async ({ pay_link, source, order }) => {
      if (source && order) {
        const s = byId(source);
        const rows = tidyVouchers(await s.vouchers(), { status: "all" }).filter((r) => r.order != null && String(r.order) === order);
        return { source: s.name, order, status: rows[0]?.status ?? "not_found", vouchers: rows };
      }
      if (!pay_link) throw new Error("Give pay_link, or source and order.");
      const outcome = payOutcome(pay_link.split("/").filter(Boolean).at(-1));
      if (!outcome) return { status: "not_found", note: "Pay links are remembered for a day, and not across a restart. Check my_vouchers." };
      if (outcome.status !== "paid" && outcome.status !== "unknown") return outcome;
      const s = byId(outcome.source);
      const since = outcome.created.slice(0, 10);
      return { ...outcome, vouchers: tidyVouchers(await s.vouchers(since), { status: "all", since }) };
    }),
  );

  return server;
}

const safeEq = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const MAX_BODY = 1024 * 1024;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      data += c;
      if (data.length > MAX_BODY) {
        req.destroy();
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : undefined);
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

export function createHttpHandler(env = process.env) {
  const token = env.MCP_AUTH_TOKEN;
  if (!token || token.length < 16) throw new Error("MCP_AUTH_TOKEN (16+ characters) is required in http mode");

  return async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/healthz") return void res.writeHead(200).end("ok");
      if (url.pathname !== "/mcp") return void res.writeHead(404).end();
      if (!safeEq(req.headers.authorization ?? "", `Bearer ${token}`)) return void res.writeHead(401).end();
      if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
      const body = await readJson(req);
      const server = createServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) res.writeHead(e?.status ?? 500).end(e?.status ? e.message : "error");
      if (!e?.status) console.error(e);
    }
  };
}
