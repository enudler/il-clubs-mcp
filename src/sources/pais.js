import fs from "node:fs";
import path from "node:path";
import { writePrivate } from "../util.js";
import { entities, faceValue, israelDate, relevance, shekels } from "../rank.js";

export const id = "pais";
export const name = "פיס פלוס";

const SITE = "https://paisplus.co.il";
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;
const OLD_MS = 3 * DAY_MS;
const EMPTY_MS = 20 * 60 * 60 * 1000;
const cacheFile = () => path.join(process.env.DATA_DIR || "data", "pais.json");
let refreshing = null;
let lastAttempt = -Infinity;

export const plain = (html) =>
  entities(String(html ?? "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ")).replace(/\s+/g, " ").trim();

export function parseCards(page) {
  const cards = [];
  for (const chunk of page.split('<a data-id="').slice(1)) {
    const head = chunk.match(/^(\d+)" class="card-item[^"]*" href="(\/product\/\d+)"/);
    const title = chunk.match(/class="card-title">([\s\S]*?)<\/h3>/);
    if (!head || !title) continue;
    const sub = chunk.match(/class="card-sub-title">([\s\S]*?)<div class="card-footer"/);
    const price = chunk.match(/class="price-number">([\s\S]*?)<\/div>/);
    cards.push({ id: Number(head[1]), title: plain(title[1]), details: sub ? plain(sub[1]) : "", price: price ? plain(price[1]) : "", url: SITE + head[2] });
  }
  return cards;
}

async function get(url) {
  const res = await fetch(url, { headers: { "User-Agent": "il-clubs-mcp" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

// ponytail: crawls the ~90 category pages, not every product page; crawl products if items go missing
export async function refresh() {
  const sitemap = await get(`${SITE}/sitemap.xml`);
  const now = new Date().toISOString();
  const fresh = new Map();
  const failed = new Set();
  const loaded = new Set();
  const blank = new Map();
  for (const cat of [...new Set(sitemap.match(/\/category\/\d+/g))].sort()) {
    try {
      const page = await get(SITE + cat);
      const cards = parseCards(page);
      if (!cards.length && page.includes('<a data-id="')) throw new Error("no card parsed (markup changed)");
      const category = plain(page.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "").split("|")[0].trim();
      if (cards.length) loaded.add(category);
      else blank.set(cat, category);
      for (const card of cards) {
        const item = fresh.get(card.id) ?? { ...card, pages: {}, fetched: now };
        item.pages[cat] = category;
        fresh.set(card.id, item);
      }
    } catch (e) {
      failed.add(cat);
      console.error(`pais: skip ${cat}: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  // Checked before the merge: kept items would hide a crawl that read nothing.
  if (!fresh.size) throw new Error("no benefits parsed; keeping the old cache");
  const old = load();
  const empty = judgeEmpty(old, blank, now, failed, loaded);
  const { items, kept } = merge(old, fresh, failed, loaded);
  if (failed.size) console.error(`pais: ${failed.size} categories failed, ${kept} earlier items kept`);
  save({ refreshed: items.map((it) => it.fetched).sort()[0], checked: now, ...(Object.keys(empty).length && { empty }), items });
  return items.length;
}

// A cache written before `pages` has only category names.
const pagesOf = (item) => item.pages ?? Object.fromEntries(item.categories.map((c) => [`name:${c}`, c]));

/**
 * A page with no products may be a block or error page, so where earlier items may be on it, it counts as failed until it
 * is still empty 20 hours later. Adds each blank page to `failed` or `loaded`, and returns since when the doubted ones are empty.
 */
function judgeEmpty(old, blank, now, failed, loaded) {
  const held = (old?.items ?? []).flatMap((it) => Object.entries(pagesOf(it)));
  // Items known only by category name can be on any blank page while no page with products has that name.
  const unplaced = held.some(([key, category]) => key.startsWith("name:") && !loaded.has(category));
  const empty = {};
  // A page that could not be read says nothing either way, so its count stands.
  for (const cat of failed) if (old?.empty?.[cat]) empty[cat] = old.empty[cat];
  for (const [cat, category] of blank) {
    const since = old?.empty?.[cat] ?? now;
    if (Date.parse(now) - Date.parse(since) < EMPTY_MS && (unplaced || held.some(([key]) => key === cat))) {
      console.error(`pais: ${cat} has no products; keeping its earlier items until it stays empty`);
      failed.add(cat);
      empty[cat] = since;
    } else loaded.add(category);
  }
  return empty;
}

/** The fresh items, plus what earlier items had on pages that could not be read this time. */
function merge(old, fresh, failed, loaded) {
  const byId = new Map(fresh);
  let kept = 0;
  for (const item of old?.items ?? []) {
    const carried = Object.entries(pagesOf(item)).filter(([key, category]) =>
      key.startsWith("name:") ? failed.size > 0 && !loaded.has(category) : failed.has(key),
    );
    if (!carried.length) continue;
    const found = fresh.get(item.id);
    if (found) Object.assign(found.pages, Object.fromEntries(carried));
    else {
      byId.set(item.id, { ...item, pages: Object.fromEntries(carried), fetched: item.fetched ?? old.refreshed });
      kept++;
    }
  }
  const items = [...byId.values()].map((it) => ({ ...it, categories: [...new Set(Object.values(it.pages))] }));
  return { items, kept };
}

/** Replaces the cache in one step, so a failed or cut write leaves the old file. */
function save(cache) {
  const file = cacheFile();
  // The pid keeps a command-line refresh off the server's temporary file.
  writePrivate(file, JSON.stringify(cache), `${file}.${process.pid}.tmp`);
}

function load() {
  try {
    return JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
  } catch {
    return null;
  }
}

/** Starts a crawl when the last good one is a day old, at most once an hour; returns the running crawl, if any. */
export function refreshIfStale(cache = load()) {
  // `checked`, not `refreshed`: a category that keeps failing must not cause a crawl every hour.
  if (cache && Date.now() - Date.parse(cache.checked ?? cache.refreshed) < DAY_MS) return refreshing ?? undefined;
  if (!refreshing && Date.now() - lastAttempt >= RETRY_MS) {
    lastAttempt = Date.now();
    refreshing = refresh()
      .catch((e) => console.error(`pais refresh failed: ${e.message}`))
      .finally(() => (refreshing = null));
  }
  return refreshing ?? undefined;
}

/** What to tell the user when the oldest prices in the catalog are more than 3 days old; otherwise null. */
export function warning(cache = load()) {
  if (!cache || !(Date.now() - Date.parse(cache.refreshed) > OLD_MS)) return null;
  const date = israelDate(new Date(cache.refreshed));
  return { catalog_date: date, note: `Some or all ${name} prices were last read on ${date}. Tell the user, and check the price on the offer's page.` };
}

const NOT_READY = "catalog is still downloading, or the last download failed and is retried after an hour";

function catalogStatus() {
  const cache = load();
  if (!cache) return { ready: false, reason: NOT_READY };
  const old = warning(cache);
  return { ready: true, cache_date: israelDate(new Date(cache.refreshed)), items: cache.items.length, ...(old && { note: old.note }) };
}

export const status = () => ({ ready: true, signed_in: false, note: "public catalog: search here, buy on the site from the offer's url", catalog: catalogStatus() });

const toOffer = (it) => {
  const pay = shekels(it.price);
  const value = faceValue(`${it.title} ${it.details}`);
  return {
    offer_id: `pais:${it.id}`,
    source: name,
    title: entities(it.title),
    details: entities(it.details),
    pay,
    gets: value && value > pay ? value : null,
    price_text: it.price,
    url: it.url,
  };
};

function catalog() {
  const cache = load();
  refreshIfStale(cache);
  if (!cache) throw new Error(NOT_READY);
  return cache;
}

/** Pais refuses every sign-in from an automated browser, so its offers are bought on the site. */
export async function addToCart(offerId) {
  const product = offerId.split(":")[1];
  return { added: false, pay_here: `https://paisplus.co.il/product/${product}`, note: `${name} is bought on its own site (pay_here), signed in there.` };
}

export async function search(need) {
  return catalog()
    .items.filter((it) => relevance({ title: it.title, details: `${it.details} ${it.categories.join(" ")}` }, need))
    .map(toOffer);
}

/** The whole catalog; `checked_at` on the list is when its oldest prices were read. */
export async function deals() {
  const { items, refreshed } = catalog();
  return Object.assign(items.map((it) => ({ ...toOffer(it), sections: it.categories.map(entities) })), { checked_at: refreshed });
}
