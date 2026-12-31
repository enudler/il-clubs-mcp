import { cents, faceValue, storeUrl } from "../rank.js";

export const id = "htzone";
export const name = "הייטקזון";

const HOME = "https://www.htzone.co.il";
const MCP = `${HOME}/mcp`;
const MAX_PAGES = 3;
// "20% הנחה לסטטוס PRO²". A ceiling ("עד 20%") or the top of a range is no price.
const STATUS_DISCOUNT = /(?<!(?:עד[\s-]*(?:כ[\s-]*)?|\d\s*%?\s*(?:[-–]|ל-))\s*)(?<![\d.])(\d+(?:\.\d+)?)%\s*הנחה\s+לסטטוס\s+([^\s|·,]+)/;

/** The discount for a Hitechzone status, and the price it gives off the face value when no price is shown (an estimate). */
function statusPrice(subtitle, pay, gets) {
  const [, percent, status] = String(subtitle ?? "").slice(0, 2000).match(STATUS_DISCOUNT) ?? [];
  if (!(percent > 0 && percent < 100)) return {};
  const condition = `לבעלי סטטוס ${status} בהייטקזון (${percent}% הנחה)`;
  if (pay != null || gets == null) return { bonus_condition: condition };
  return { bonus_condition: `${condition}; המחיר חושב מהשווי`, bonus_pay: cents(gets * (1 - percent / 100)), bonus_pay_estimated: true };
}

async function searchPage(query, page) {
  const res = await fetch(MCP, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "User-Agent": "il-clubs-mcp" },
    body: JSON.stringify({ jsonrpc: "2.0", id: page, method: "tools/call", params: { name: "search_products", arguments: { query, page } } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.text();
  try {
    const data = raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? raw;
    const envelope = JSON.parse(data).result;
    const result = JSON.parse(envelope.content[0].text);
    if (!envelope.isError && Array.isArray(result.products) && result.products.every((p) => typeof p?.title === "string")) return result;
  } catch {}
  throw new Error("unexpected answer (site change)");
}

export function status() {
  return { ready: true, note: "public search; member-only prices show as unknown" };
}

export async function search(need) {
  const products = [];
  let pages = 1;
  for (let page = 1; page <= Math.min(pages, MAX_PAGES); page++) {
    const result = await searchPage(need, page);
    products.push(...result.products);
    pages = result.total_pages ?? 1;
  }
  const offers = products.map((p) => {
    // The url becomes the page the user pays on, and stands in for a missing id: never another host.
    const url = storeUrl(p.url, HOME, "htzone.co.il");
    const pay = typeof p.price === "number" ? p.price : null;
    const value = faceValue(`${p.title} ${p.subtitle ?? ""}`);
    const gets = value && value > pay ? value : null;
    return {
      offer_id: `htzone:${p.id ?? (url === HOME ? p.title : url)}`,
      source: name,
      title: p.title,
      brand: p.brand,
      details: p.subtitle ?? "",
      pay,
      gets,
      ...statusPrice(p.subtitle, pay, gets),
      price_text: p.price == null ? "מחיר לחברים מחוברים בלבד" : undefined,
      url,
    };
  });
  return Object.assign(offers, pages > MAX_PAGES && { cut: `first ${MAX_PAGES} pages` });
}
