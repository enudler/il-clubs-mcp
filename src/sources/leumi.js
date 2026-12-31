// Leumi Bonus: Finiti's platform again, but public: one HEAD hands out the session and XSRF cookies, no sign-in.
import { inSections } from "../deals.js";
import { faceValue } from "../rank.js";
import { plain } from "./pais.js";

export const id = "leumi";
export const name = "לאומי בונוס";

const SITE = "https://bonus.leumi.co.il";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const MAX_PAGES = 3;
const BONUS_CONDITION = "במסגרת הבונוס החודשי של כרטיס לאומי";
let jar = null;

async function prime() {
  const res = await fetch(`${SITE}/`, { method: "HEAD", headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
  jar = Object.fromEntries(res.headers.getSetCookie().map((c) => c.split(";")[0].split(/=(.*)/s).slice(0, 2)));
  if (!jar.bonus_session || !jar["XSRF-TOKEN"]) throw new Error("no session cookie (blocked or site change)");
}

async function post(path, page, retried = false) {
  if (!jar) await prime();
  const res = await fetch(SITE + path, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `bonus_session=${jar.bonus_session}`,
      "X-XSRF-TOKEN": decodeURIComponent(jar["XSRF-TOKEN"]),
    },
    body: new URLSearchParams({ page: String(page) }),
    signal: AbortSignal.timeout(30_000),
  });
  // The session lasts 30 idle minutes; a stale one answers 419.
  if (res.status === 419 && !retried) {
    jar = null;
    return post(path, page, true);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const answer = await res.json();
  if (answer.status_code !== 0) throw new Error(answer.status_msg ?? "refused");
  return answer;
}

async function products(path) {
  const all = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const answer = await post(path, page);
    if (!Array.isArray(answer.products)) throw new Error("unexpected answer (site change)");
    all.push(...answer.products);
    if (answer.has_more !== "Y") break;
    if (page === MAX_PAGES) all.cut = `first ${MAX_PAGES} pages`;
  }
  return all;
}

export function toOffers(products) {
  return products.map((p) => {
      const pay = Number(p.discounted_price) || Number(p.club_price) || null;
      const bonus = Number(p.club_price);
      const market = Number(p.market_price);
      return {
        offer_id: `${id}:${p.product_id}`,
        source: name,
        title: plain(p.name),
        brand: plain(p.provider_name ?? ""),
        details: plain(p.short_description ?? ""),
        pay,
        ...(bonus && bonus < pay && { bonus_pay: bonus, bonus_condition: BONUS_CONDITION }),
        gets: market > pay ? market : null,
        url: `${SITE}/product/${p.seo_friendly_uri || p.product_id}`,
      };
    });
}

export function status() {
  return { ready: true, note: "public catalog; buy on the site with a Leumi login" };
}

export async function search(need) {
  const found = await products(`/search/${encodeURIComponent(need)}/N`);
  return Object.assign(toOffers(found), found.cut && { cut: found.cut });
}

/** The home page's sections ("בונוס לסופ"ש בלבד", "מומלץ וחדש באתר", ...), one at a time. */
export async function deals() {
  const home = await post("/homepage", 1);
  const sections = home.categories?.find((c) => c.is_homepage === "Y")?.categories ?? [];
  if (!sections.length) throw new Error("no home sections (site change)");
  const lists = [];
  for (const c of sections) lists.push([plain(c.name), toOffers(await products(`/category/${c.category_id}`))]);
  // A category lists the lowest price but the market price of the dearest option, so only a stated value counts.
  return inSections(lists).map((o) => ({ ...o, gets: faceValue(o.details) > o.pay ? faceValue(o.details) : null }));
}
