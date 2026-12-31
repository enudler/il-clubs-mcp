// Cal's and Diners' experience stores: one PHP platform, public search pages, buying on the site with a card login.
// An empty search lists the whole store.
import { faceValue } from "../rank.js";
import { plain } from "./pais.js";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const number = (text, re) => {
  const m = text.match(re);
  return m ? Number(m[1].replace(/,/g, "")) : null;
};

/** Cards of a search page: "<title> החל מ- ₪185 במקום ₪200" or "ב ₪X במקום ₪Y"; percent-off deals carry no price. */
export function parseResults(page) {
  // Every results page, empty ones included, says how many it found; without it the answer is a block or a site change.
  const header = page.match(/נמצאו\s*<strong>\s*<span class="animate-count">\s*([\d,]*)/);
  if (!header) throw new Error("no results page (blocked or site change)");
  const byPid = new Map();
  for (const block of page.split('<div class="col-12 col-lg-3').slice(1)) {
    const pid = block.match(/product\.php\?pid=([0-9A-F-]+)/i)?.[1];
    const h3 = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1];
    if (!pid || !h3 || byPid.has(pid)) continue;
    const cut = h3.indexOf("<span");
    const price = plain(cut < 0 ? "" : h3.slice(cut));
    const details = plain(block.match(/<p class="d-table-row">([\s\S]*?)<\/p>/)?.[1] ?? "");
    byPid.set(pid, {
      pid,
      title: plain(cut < 0 ? h3 : h3.slice(0, cut)),
      details,
      // Some vouchers give the price only in the details: "שובר כספי בשווי 200 ₪ ב-169 ₪ בלבד".
      pay: number(price, /₪\s*([\d,.]+)/) ?? number(details, /ב-\s*([\d,.]+)\s*₪/),
      gets: number(price, /במקום\s*₪\s*([\d,.]+)/) ?? faceValue(details),
      from: price.includes("החל מ"),
    });
  }
  // Results were counted but no card was read. An unreadable count is 0 here, and passes.
  if (!byPid.size && Number(header[1].replace(/,/g, "")) > 0) throw new Error("unexpected answer (site change)");
  return [...byPid.values()];
}

function store({ id, name, site }) {
  async function search(need) {
    const res = await fetch(`${site}/searchresults.php?search_key=${encodeURIComponent(need)}`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseResults(await res.text()).map((c) => ({
        offer_id: `${id}:${c.pid}`,
        source: name,
        title: c.title,
        details: [c.details, c.from && "המחיר הנמוך מבין כמה ערכים"].filter(Boolean).join(" · "),
        pay: c.pay,
        gets: c.gets && c.gets > c.pay ? c.gets : null,
        url: `${site}/product.php?pid=${c.pid}`,
      }));
  }
  const status = () => ({ ready: true, note: "public catalog; buy on the site with a card login" });
  return { id, name, search, deals: () => search(""), status };
}

export const cal = store({ id: "cal", name: "כאל", site: "https://www.cal-store.co.il" });
export const diners = store({ id: "diners", name: "דיינרס", site: "https://www.diners-store.co.il" });
