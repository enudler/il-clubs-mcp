// Max's benefits search. www.max.co.il sits behind a captcha wall; the catalog API on onlinelcapi answers openly.
import { faceValue, storeUrl } from "../rank.js";

export const id = "max";
export const name = "max";

const API = "https://onlinelcapi.max.co.il/api/search/search";
const TAKE = 50;
const UNEXPECTED = "unexpected answer (site change)";
const number = (text, re) => {
  const m = String(text ?? "").match(re);
  return m ? Number(m[1].replace(/,/g, "")) : null;
};

/** Prices are only in the subtitle text: "ב-328 ₪ במקום 390 ₪", "1+1 החל מ-50 ₪". */
export function toOffers(items) {
  return items
    .filter((i) => i.alias === "benefit")
    .map((i) => {
      const pay = number(i.subtitle, /[במ]-\s*([\d,.]+)\s*₪/);
      const value = number(i.subtitle, /במקום\s*([\d,.]+)\s*₪/) ?? faceValue(i.subtitle);
      return {
        offer_id: `${id}:${i.id}`,
        source: name,
        title: i.title,
        details: i.subtitle ?? "",
        pay,
        gets: value && value > pay ? value : null,
        // The url becomes the page the user pays on: never another host.
        url: storeUrl(i.url, "https://www.max.co.il", "max.co.il"),
      };
    });
}

export function status() {
  return { ready: true, note: "public catalog; buy on the site with a Max login" };
}

export async function search(need) {
  const params = new URLSearchParams({ text: need, skip: "0", take: String(TAKE), isLoadRegions: "false", regionId: "", contentUrl: "" });
  const res = await fetch(`${API}?${params}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  let answer;
  try {
    answer = JSON.parse(body);
  } catch {
    throw new Error(UNEXPECTED);
  }
  if (answer?.returnCode !== 0) throw new Error(answer?.rcDesc ?? "search refused");
  const items = answer.result?.searchItems;
  // Without the alias check a renamed field would filter every item out.
  const known = (i) => typeof i?.alias === "string" && (i.alias !== "benefit" || typeof i.title === "string");
  if (!Array.isArray(items) || !items.every(known)) throw new Error(UNEXPECTED);
  // The API's total is not read, so a full answer may or may not be all of it.
  return Object.assign(toOffers(items), items.length >= TAKE && { cut: `first ${TAKE} results; there may be more` });
}
