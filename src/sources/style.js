// Isracard's, Amex's and the PowerCard club's voucher stores on the STYLE platform: public PHP pages whose cards carry the prices as data- attributes.
import { inSections } from "../deals.js";
import { plain } from "./pais.js";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

/** An empty search shows suggestions. */
export function parseResults(page) {
  if (!page.includes('class="benefit-grid"')) throw new Error("no results page (blocked or site change)");
  if (page.includes("benefit-grid-empty")) return [];
  const found = cards(page);
  if (!found.length) throw new Error("unexpected answer (site change)");
  return found;
}

/** A category page: its name and every card, on one page. */
export function parseCategory(page) {
  return { section: plain(page.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? ""), cards: cards(page) };
}

function cards(page) {
  const cards = [];
  // The data-item attributes sit on the link (TOP) or on a div inside it.
  for (const [, attrs, inner] of page.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const href = attrs.match(/href="([^"]*)"/)?.[1];
    const card = attrs + inner;
    if (!href || !card.includes("data-item-id") || !card.includes("data-item-name")) continue;
    const attr = (name) => card.match(new RegExp(`data-item-${name}="([^"]*)"`))?.[1];
    const title = plain(attr("name") ?? "");
    const brand = plain(attr("brand") ?? "");
    const pay = Number(attr("price")) || null;
    const gets = Number(attr("original-price")) || null;
    cards.push({
      id: attr("id"),
      title,
      brand,
      details: [plain(card.match(/(?:product-desciption|xcard-content)">([\s\S]*?)<\/(?:div|p)>/)?.[1] ?? ""), pay ? "" : plain(card.match(/product-price-list">([\s\S]*?)<\/div>/)?.[1] ?? "")]
        .filter(Boolean)
        .join(" · "),
      pay,
      gets: gets > pay ? gets : null,
      path: plain(href),
    });
  }
  return cards;
}

function store({ id, name, site, note = "public catalog; buy on the site with a card login" }) {
  async function get(path) {
    const res = await fetch(site + path, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }
  // The url becomes the page the user signs in on to pay: never another host.
  const onSite = (path) => {
    const url = new URL(path, `${site}/`);
    return url.origin === site ? url.href : site;
  };
  const toOffer = (c) => ({ offer_id: `${id}:${c.id}`, source: name, title: c.title, brand: c.brand, details: c.details, pay: c.pay, gets: c.gets, url: onSite(c.path) });
  const search = async (need) => parseResults(await get(`/?page=s&s=${encodeURIComponent(need)}`)).map(toOffer);

  /** Every top category ("חדש במועדון", "מזון", ...), one page each, one at a time. */
  async function deals() {
    const paths = new Set([...(await get("/?page=category")).matchAll(/href="(\/\?page=category&(?:amp;)?id=\d+[^"]*)"/g)].map((m) => plain(m[1])));
    if (!paths.size) throw new Error("no categories (blocked or site change)");
    const lists = [];
    for (const path of paths) {
      const { section, cards } = parseCategory(await get(path));
      lists.push([section, cards.map(toOffer)]);
    }
    return inSections(lists);
  }
  const status = () => ({ ready: true, note });
  return { id, name, search, deals, status };
}

export const isracard = store({ id: "isracard", name: "ישראכרט", site: "https://www.isracard-shop.co.il" });
export const isracardTop = store({ id: "isracardtop", name: "ישראכרט TOP", site: "https://top.style.co.il" });
export const amex = store({ id: "amex", name: "אמריקן אקספרס", site: "https://amex.style.co.il" });
export const powercard = store({ id: "powercard", name: "PowerCard", site: "https://powercard.style.co.il", note: "public catalog; buy on the site with a card login; a PowerCard card may be needed" });
