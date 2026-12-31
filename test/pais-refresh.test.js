import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import * as pais from "../src/sources/pais.js";
import { pais as source } from "../src/sources/finiti.js";
import { createServer, find } from "../src/server.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.parse("2026-01-10T10:00:00.000Z");
const LATER = START + 2 * DAY;
const iso = (ms) => new Date(ms).toISOString();

const card = (id, title = `מוצר לדוגמה ${id}`) =>
  `<a data-id="${id}" class="card-item" href="/product/${id}"><h3 class="card-title">${title}</h3><div class="price-number">${id} ₪</div></a>`;
const page = (name, ...cards) => `<title>${name} | דוגמה</title>${cards.join("")}`;

/** A temporary DATA_DIR, a mocked clock and a made-up site. A page that is a number answers that status; an Error is thrown. */
function setup(t) {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-"));
  t.after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date"], now: START });
  t.mock.method(console, "error", () => {});
  // The crawl's pause between pages is skipped.
  const wait = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms) => (ms === 1000 ? setImmediate(fn) : wait(fn, ms)));
  const site = { pages: {}, sitemap: null, sitemapReads: 0 };
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname } = new URL(url);
    let answer = site.pages[pathname];
    if (pathname === "/sitemap.xml") {
      site.sitemapReads++;
      answer = site.sitemap ?? Object.keys(site.pages).join(" ");
    }
    if (answer instanceof Error) throw answer;
    return typeof answer === "number" ? new Response("", { status: answer }) : new Response(answer);
  });
  return site;
}

const file = () => path.join(process.env.DATA_DIR, "pais.json");
const read = () => JSON.parse(fs.readFileSync(file(), "utf8"));
const write = (cache) => fs.writeFileSync(file(), JSON.stringify(cache));
const byId = () => Object.fromEntries(read().items.map((it) => [it.id, it]));
const ids = () => read().items.map((it) => it.id).sort((a, b) => a - b);
const noTmp = () => assert.deepEqual(fs.readdirSync(process.env.DATA_DIR).filter((f) => f.endsWith(".tmp")), []);
const item = (id, categories, extra) => ({ id, title: `מוצר לדוגמה ${id}`, details: "", price: "10 ₪", url: "", categories, ...extra });

for (const [what, failure] of [["HTTP 500", 500], ["a timeout", new DOMException("timed out", "TimeoutError")]]) {
  test(`pais: a category that fails with ${what} keeps its earlier items`, async (t) => {
    const site = setup(t);
    site.pages = { "/category/1": page("אלף", card(1)), "/category/2": page("בית", card(2)) };
    await pais.refresh();
    t.mock.timers.setTime(LATER);
    site.pages = { "/category/1": failure, "/category/2": page("בית", card(2), card(3)) };
    await pais.refresh();
    assert.deepEqual(ids(), [1, 2, 3]);
    assert.deepEqual([byId()[1].fetched, byId()[2].fetched], [iso(START), iso(LATER)]);
    assert.deepEqual([read().refreshed, read().checked], [iso(START), iso(LATER)]);
    assert.deepEqual((await pais.search("מוצר לדוגמה 1")).map((o) => o.offer_id), ["pais:1"]);
    noTmp();
  });
}

test("pais: an item of two categories stays under the one that failed", async (t) => {
  const site = setup(t);
  site.pages = { "/category/1": page("אלף", card(1), card(2)), "/category/2": page("בית", card(1), card(2)), "/category/3": page("גימל", card(2)) };
  await pais.refresh();
  assert.deepEqual(byId()[1].categories, ["אלף", "בית"]);
  site.pages = { "/category/1": 500, "/category/2": page("בית", card(9)), "/category/3": page("גימל", card(2)) };
  await pais.refresh();
  assert.deepEqual(byId()[1].categories, ["אלף"]);
  assert.deepEqual(byId()[1].pages, { "/category/1": "אלף" });
  assert.deepEqual(byId()[2].categories, ["גימל", "אלף"], "read again, and still listed under the failed one");
});

test("pais: a crawl that reads nothing leaves the file byte for byte", async (t) => {
  const site = setup(t);
  site.pages = { "/category/1": page("אלף", card(1)), "/category/2": page("בית", card(2)) };
  await pais.refresh();
  const before = fs.readFileSync(file());
  const unchanged = async (why) => {
    await assert.rejects(pais.refresh(), why);
    assert.deepEqual(fs.readFileSync(file()), before);
    noTmp();
  };
  site.pages = { "/category/1": 500, "/category/2": 500 };
  await unchanged(/no benefits parsed/);
  site.pages = { "/category/1": page("אלף"), "/category/2": page("בית") };
  await unchanged(/no benefits parsed/);
  site.sitemap = "<urlset></urlset>";
  await unchanged(/no benefits parsed/);
  site.sitemap = new Error("offline");
  await unchanged(/offline/);
});

test("pais: an item gone from a page that loaded is removed", async (t) => {
  const site = setup(t);
  site.pages = { "/category/1": page("אלף", card(1), card(2)), "/category/2": page("בית", card(3)) };
  await pais.refresh();
  site.pages = { "/category/1": page("אלף", card(1)), "/category/2": page("בית", card(3)) };
  await pais.refresh();
  assert.deepEqual(ids(), [1, 3]);
});

/** Two categories with one item each, then the first one's page comes back with no products. */
async function emptied(t) {
  const site = setup(t);
  const full = page("אלף", card(1));
  site.pages = { "/category/1": full, "/category/2": page("בית", card(2)) };
  await pais.refresh();
  // A block page: its title is not the category's.
  const blank = page("חסום");
  const crawl = async (at, first = blank) => {
    t.mock.timers.setTime(at);
    site.pages["/category/1"] = first;
    await pais.refresh();
  };
  return { site, full, crawl };
}

test("pais: an empty page keeps the items; still empty a day later, they are removed", async (t) => {
  const { crawl } = await emptied(t);
  await crawl(START + DAY);
  assert.deepEqual(ids(), [1, 2]);
  assert.deepEqual(read().empty, { "/category/1": iso(START + DAY) });
  assert.equal(byId()[1].fetched, iso(START));
  await crawl(START + DAY + 20 * HOUR - 1);
  assert.deepEqual(ids(), [1, 2], "less than 20 hours after the first");
  await crawl(START + DAY + 20 * HOUR);
  assert.deepEqual(ids(), [2]);
  assert.equal("empty" in read(), false);
});

test("pais: a normal page between two empty ones resets the count", async (t) => {
  const { full, crawl } = await emptied(t);
  await crawl(START + DAY);
  await crawl(START + 2 * DAY, full);
  assert.equal("empty" in read(), false);
  await crawl(START + 3 * DAY);
  assert.deepEqual(ids(), [1, 2]);
  assert.deepEqual(read().empty, { "/category/1": iso(START + 3 * DAY) });
});

test("pais: a failed page or crawl neither counts as empty nor resets the count", async (t) => {
  const { site, crawl } = await emptied(t);
  await crawl(START + DAY);
  await crawl(START + 2 * DAY, 500);
  assert.deepEqual(read().empty, { "/category/1": iso(START + DAY) });
  site.pages["/category/2"] = 500;
  await assert.rejects(crawl(START + 3 * DAY));
  site.pages["/category/2"] = page("בית", card(2));
  await crawl(START + 4 * DAY);
  assert.deepEqual(ids(), [2]);
});

test("pais: a page that never had items is simply empty", async (t) => {
  const site = setup(t);
  site.pages = { "/category/1": page("אלף", card(1)), "/category/2": page("בית") };
  await pais.refresh();
  await pais.refresh();
  assert.equal("empty" in read(), false);
  assert.deepEqual(ids(), [1]);
});

test("pais: an old cache keeps an empty page's items for a day, whatever the page's title", async (t) => {
  const site = setup(t);
  write({ refreshed: iso(START - DAY), items: [item(1, ["אלף"]), item(2, ["בית"])] });
  site.pages = { "/category/1": page("חסום"), "/category/2": page("בית", card(2)) };
  await pais.refresh();
  assert.deepEqual(ids(), [1, 2]);
  t.mock.timers.tick(DAY);
  await pais.refresh();
  assert.deepEqual(ids(), [2]);
});

test("pais: a page whose cards no longer parse keeps its earlier items", async (t) => {
  const site = setup(t);
  site.pages = { "/category/1": page("אלף", card(1)), "/category/2": page("בית", card(2)) };
  await pais.refresh();
  site.pages["/category/1"] = page("אלף", '<a data-id="1" class="new-markup">');
  await pais.refresh();
  assert.deepEqual(ids(), [1, 2]);
});

test("pais: an old cache keeps, after a failed page, the unseen items of categories that did not load", async (t) => {
  const site = setup(t);
  const old = { refreshed: iso(START - DAY), items: [item(1, ["אלף"]), item(2, ["בית"]), item(3, ["אלף", "בית"])] };
  write(old);
  site.pages = { "/category/1": 500, "/category/2": page("בית", card(4)) };
  await pais.refresh();
  assert.deepEqual(ids(), [1, 3, 4]);
  assert.deepEqual(byId()[3].categories, ["אלף"]);
  assert.equal(byId()[1].fetched, old.refreshed);
  assert.equal(read().refreshed, old.refreshed);

  write(old);
  site.pages["/category/1"] = page("אלף", card(5));
  await pais.refresh();
  assert.deepEqual(ids(), [4, 5], "with no failure the old items are replaced");
});

test("pais: with no cache or a corrupt one, a partial crawl writes what loaded", async (t) => {
  const site = setup(t);
  site.pages = { "/category/1": 500, "/category/2": page("בית", card(2)) };
  await pais.refresh();
  assert.deepEqual(ids(), [2]);
  fs.writeFileSync(file(), "{ cut");
  await pais.refresh();
  assert.deepEqual(ids(), [2]);
});

test("pais: a failed write keeps the old file and leaves no temporary one", async (t) => {
  const site = setup(t);
  site.pages = { "/category/1": page("אלף", card(1)) };
  await pais.refresh();
  const before = fs.readFileSync(file());
  site.pages = { "/category/1": page("אלף", card(2)) };
  t.mock.method(fs, "renameSync", () => {
    throw new Error("disk says no");
  });
  await assert.rejects(pais.refresh(), /disk says no/);
  assert.deepEqual(fs.readFileSync(file()), before);
  noTmp();
});

for (const [what, cache] of [["a stale cache", { refreshed: iso(START - 2 * DAY), items: [item(1, ["אלף"])] }], ["no cache", null]]) {
  test(`pais: after a failed crawl with ${what}, searches start no new one for an hour`, async (t) => {
    const site = setup(t);
    site.sitemap = new Error("offline");
    if (cache) write(cache);
    // Its own instance: the last attempt is module state.
    const fresh = await import(`../src/sources/pais.js?backoff=${encodeURIComponent(what)}`);
    const search = () => fresh.search("מוצר").catch((e) => assert.match(e.message, /retried after an hour/));
    await Promise.all([search(), search(), search()]);
    await fresh.refreshIfStale();
    await search();
    t.mock.timers.tick(HOUR - 1);
    await search();
    assert.equal(site.sitemapReads, 1);
    t.mock.timers.tick(1);
    await fresh.refreshIfStale();
    assert.equal(site.sitemapReads, 2);
  });
}

test("pais: after a partial success there is no new crawl for a day, however old the kept items", async (t) => {
  const site = setup(t);
  write({ refreshed: iso(START - 10 * DAY), items: [item(1, ["אלף"])] });
  site.pages = { "/category/1": 500, "/category/2": page("בית", card(2)) };
  const fresh = await import("../src/sources/pais.js?partial");
  await fresh.refreshIfStale();
  assert.equal(read().refreshed, iso(START - 10 * DAY));
  t.mock.timers.tick(DAY - 1);
  assert.equal(fresh.refreshIfStale(), undefined);
  assert.equal(site.sitemapReads, 1);
  t.mock.timers.tick(1);
  await fresh.refreshIfStale();
  assert.equal(site.sitemapReads, 2);
});

test("pais: deals gives when the prices were read, and the warning once they are over 3 days old", async (t) => {
  setup(t);
  const client = new Client({ name: "test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer().connect(far);
  await client.connect(near);
  t.after(() => client.close());
  const deals = async () => JSON.parse((await client.callTool({ name: "deals", arguments: { source: "pais" } })).content[0].text)[0];
  const cache = (refreshed) => write({ refreshed, checked: iso(Date.now()), items: [item(1, ["אלף"])] });

  const refreshed = iso(START - 3 * DAY);
  cache(refreshed);
  const atLimit = await deals();
  assert.equal(atLimit.checked_at, refreshed);
  assert.equal("warning" in atLimit, false);

  // The listing is reused, so its age counts, even after the catalog itself was read again.
  t.mock.timers.tick(1);
  cache(iso(Date.now()));
  const old = await deals();
  assert.equal(old.checked_at, refreshed);
  assert.equal(old.warning.catalog_date, "2026-01-07");
  assert.match(old.warning.note, /2026-01-07/);

  t.mock.timers.tick(DAY);
  const readAgain = iso(Date.now());
  cache(readAgain);
  const next = await deals();
  assert.equal(next.checked_at, readAgain);
  assert.equal("warning" in next, false);
});

test("pais: find_offers and status give the catalog's date once it is over 3 days old", async (t) => {
  setup(t);
  assert.equal(source.warning(), null, "no cache, no warning");
  // 22:30 UTC is the next day in Israel.
  const refreshed = "2026-01-06T22:30:00.000Z";
  write({ refreshed, checked: iso(START), items: [item(1, ["אלף"])] });
  const search = (need) => find({ need }, [source]);

  t.mock.timers.setTime(Date.parse(refreshed) + 3 * DAY);
  write({ refreshed, checked: iso(Date.now()), items: [item(1, ["אלף"])] });
  assert.equal("warnings" in (await search("מוצר")), false);
  assert.deepEqual(source.status().catalog, { ready: true, cache_date: "2026-01-07", items: 1 });

  t.mock.timers.tick(1);
  const found = await search("אין דבר כזה");
  assert.deepEqual(found.offers, []);
  assert.deepEqual(found.warnings.map((w) => [w.source, w.catalog_date]), [["פיס פלוס", "2026-01-07"]]);
  assert.match(found.warnings[0].note, /2026-01-07/);
  assert.equal(source.status().catalog.note, found.warnings[0].note);
});
