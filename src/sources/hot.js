// מועדון הוט: its public search API, signed out, and the benefits embedded in its home page. Buying is on the site.
// The site's other search host, cms.hot.co.il, answers with a bot wall and is never called.
import { inSections } from "../deals.js";
import { faceValue } from "../rank.js";
import { plain } from "./pais.js";

export const id = "hot";
export const name = "מועדון הוט";

const SITE = "https://www.hot.co.il";
const API = "https://api.hot.co.il/search/api/benefits/";
const MAX_PAGES = 3;
const MAX_API_BYTES = 2 * 1024 * 1024;
const MAX_HOME_BYTES = 6 * 1024 * 1024;
const TIER = "הוטיותר: רק למי שרוכש ב-2,500 ₪ ומעלה בכרטיס הוט";
const MEMBERS_ONLY = "מחיר לחברים מחוברים בלבד";

/** The body as text, read only up to maxBytes. */
async function get(url, maxBytes) {
  // A redirect is not followed: it could lead to a host we don't call.
  const res = await fetch(url, { headers: { "User-Agent": "il-clubs-mcp" }, redirect: "manual", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}${res.status === 403 || res.status === 429 ? " (blocked)" : ""}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`answer larger than ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Cut before and after: the site's text is untrusted, and stripping tags from a huge string is slow.
const clean = (value, max = 300) => (typeof value === "string" ? plain(value.slice(0, 2 * max)).slice(0, max) : "");

// The site's own slug rule (tm() in its script).
const SLUG = { " ": "-", "&": "-", "\\": "-", "/": "-", "'": "", "?": "", '"': "`", "`": "_", ",": "_", "%": "_" };

function link(r) {
  // "." and ".." would be read as path steps.
  const slug = r.title.slice(0, 300).toWellFormed().replace(/[ &\\/'?"`,%]/g, (c) => SLUG[c]).replace(/^\.+$/, "-");
  const path = String(r.type) === "1000" && Number.isInteger(r.option_id) ? `/סחר/${r.id}/${r.option_id}` : `/הטבה/${r.id}`;
  return new URL(`${path}/${encodeURIComponent(slug)}`, SITE).href;
}

function toOffer(r) {
  const title = clean(r.title);
  const membersOnly = Boolean(r.display_price_members_only);
  const price = r.price_after_discount;
  const shown = !membersOnly && r.display_type === "price_before_and_after" && Number.isFinite(price) && price > 0 ? price : null;
  const tier = r.benefitGroup != null;
  const text = clean(r.value);
  const value = !membersOnly && text && text !== "null" && !/^\d+(\.\d+)?$/.test(text) ? text : "";
  const cashback = clean(r.cashback_description, 1000);
  const own = [clean(r.small_text, 1000), clean(r.free_text, 1000), cashback.includes("undefined") ? "" : cashback];
  const before = r.price_before_discount;
  const stated = faceValue([title, ...own].join(" "));
  let gets = null;
  if (shown && Number.isFinite(before) && before > shown) gets = before;
  else if (!membersOnly && stated > (shown ?? 0)) gets = stated;
  const details = [tier && `${TIER}${shown ? ` (${shown} ₪)` : ""}`, ...own, shown ? "" : value].filter(Boolean);
  let priceText = shown ? undefined : value || undefined;
  if (membersOnly) priceText = MEMBERS_ONLY;
  else if (tier && shown) priceText = `מחיר הוטיותר בלבד: ${shown} ₪`;
  return {
    offer_id: `${id}:${r.id}`,
    source: name,
    title,
    brand: clean(r.item_brand),
    details: [...new Set(details)].join(" · ").slice(0, 1000),
    pay: tier ? null : shown,
    ...(tier && shown && { bonus_pay: shown }),
    ...(tier && { bonus_condition: TIER }),
    gets,
    ...(r.awaitingRestocking === true && { in_stock: false }),
    ...(priceText && { price_text: priceText }),
    url: link(r),
  };
}

const usable = (r) => r && r.active !== false && r.is_expired !== true && Number.isInteger(r.id) && clean(r.title) !== "";

export function toOffers(records) {
  return records.filter(usable).map(toOffer);
}

/** The home page's lists as [section, offers]: each slider, its main category and its sub-categories. */
export function parseHome(page) {
  const failed = () => new Error("no benefits on the home page (blocked or site change)");
  // The data is one JSON object inside an inline script; it is parsed, never run.
  const start = /(?<![\w$.])HomePage\s*=\s*(?=\{)/.exec(page);
  if (!start) throw failed();
  const rest = page.slice(start.index + start[0].length);
  const end = rest.search(/,\s*GetMethods\s*=/);
  if (end < 0) throw failed();
  let sliders;
  try {
    sliders = JSON.parse(rest.slice(0, end)).Sliders;
  } catch {
    throw failed();
  }
  if (!Array.isArray(sliders)) throw failed();
  const sections = new Map();
  for (const slider of sliders.map((s) => s?.slider).filter(Boolean)) {
    const lists = [
      [slider.title, slider.benefits],
      [slider.main_category?.title, slider.main_category?.related_benefits],
      ...(Array.isArray(slider.sub_categories) ? slider.sub_categories : []).map((c) => [c?.title, c?.related_benefits]),
    ];
    for (const [title, records] of lists) {
      const section = clean(title);
      if (!section || !Array.isArray(records)) continue;
      for (const o of toOffers(records)) {
        if (!sections.has(section)) sections.set(section, new Map());
        sections.get(section).set(o.offer_id, o);
      }
    }
  }
  if (!sections.size) throw failed();
  return [...sections].map(([section, offers]) => [section, [...offers.values()]]);
}

export function status() {
  return { ready: true, note: "public catalog; buy on the site with a HOT login; הוטיותר prices need HOT card spending" };
}

async function searchPage(query, page) {
  const params = new URLSearchParams({ query });
  params.append("fields", "category");
  params.append("fields", "benefit_title");
  params.append("showHiddenBenefits", "false");
  if (page > 1) params.append("page", String(page));
  const raw = await get(`${API}?${params}`, MAX_API_BYTES);
  let answer;
  try {
    answer = JSON.parse(raw);
  } catch {
    answer = null;
  }
  if (answer?.statusCode !== 200 || answer.status !== 1 || !Array.isArray(answer.data?.benefits?.records)) {
    throw new Error("no JSON answer (blocked or site change)");
  }
  return answer.data.benefits;
}

export async function search(need) {
  const query = need.trim();
  if (!query) return [];
  const records = [];
  let cut;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await searchPage(query, page);
    // With nothing to match, the site suggests other benefits.
    if (result.metadata?.isRecommendation === true) return [];
    records.push(...result.records);
    if (result.metadata?.hasMoreResults !== true) break;
    if (page === MAX_PAGES) cut = `first ${MAX_PAGES} pages`;
  }
  // Renamed fields would drop every record. Checked apart from usable(): only inactive or expired is a real empty result.
  if (records.length && !records.some((r) => Number.isInteger(r?.id) && typeof r.title === "string")) {
    throw new Error("unexpected answer (site change)");
  }
  return Object.assign(toOffers(records), cut && { cut });
}

/** The home page only, not the whole catalog: one request. */
export async function deals() {
  return inSections(parseHome(await get(`${SITE}/`, MAX_HOME_BYTES)));
}
