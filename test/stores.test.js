import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { find, SOURCES } from "../src/server.js";
import * as hot from "../src/sources/hot.js";
import { parseResults } from "../src/sources/cal.js";
import { search as leumiSearch, toOffers } from "../src/sources/leumi.js";
import { search as maxSearch, toOffers as maxOffers } from "../src/sources/max.js";
import { amex, isracard, powercard, parseCategory, parseResults as styleResults } from "../src/sources/style.js";

const card = (pid, h3, details = "") =>
  `<div class="col-12 col-lg-3 p-0"><a href="/product.php?pid=${pid}"></a><h3 class="x">${h3}</h3><p class="d-table-row">${details}</p></div>`;
const results = (cards) => `נמצאו <strong> <span class="animate-count"> ${cards.length} </span> תוצאות </strong>${cards.join("")}`;

test("Cal store: prices from the title or the details, one card per product, and no marker means blocked", () => {
  const page = results([
    card("A-1", `טיב טעם <span>החל מ-</span><span>₪</span>185 <span>במקום</span><span>₪200 </span>`, "למימוש בסניפים"),
    card("A-1", "duplicate"),
    card("B-2", "קרייזי ליין", "שובר כספי בשווי 200 ₪ ב-169 ₪ בלבד"),
    card("C-3", "המשביר לצרכן", "10% הנחה"),
  ]);
  assert.deepEqual(
    parseResults(page).map((c) => [c.pid, c.title, c.pay, c.gets, c.from]),
    [["A-1", "טיב טעם", 185, 200, true], ["B-2", "קרייזי ליין", 169, 200, false], ["C-3", "המשביר לצרכן", null, null, false]],
  );
  assert.deepEqual(parseResults(results([])), []);
  assert.throws(() => parseResults("<html>Request Rejected</html>"), /blocked/);
});

test("Leumi Bonus: the regular price is pay, the bonus price is bonus_pay when it is lower", () => {
  const offers = toOffers([
    { product_id: 1, name: "טיב טעם - תו בשווי 500 ₪", club_price: 379, discounted_price: 485, market_price: 500 },
    { product_id: 3, name: "חבילה", provider_name: 'סינמה סיטי בע"מ', seo_friendly_uri: "cinema", club_price: 10, discounted_price: 10, market_price: 0 },
    { product_id: 4, name: "טיב טעם - 5% הנחה", club_price: null, discounted_price: null, market_price: null },
  ]);
  assert.deepEqual(offers.map((o) => [o.offer_id, o.pay, o.gets]), [["leumi:1", 485, 500], ["leumi:3", 10, null], ["leumi:4", null, null]]);
  assert.deepEqual(offers.map((o) => o.bonus_pay), [379, undefined, undefined]);
  assert.deepEqual(offers.map((o) => o.bonus_condition), ["במסגרת הבונוס החודשי של כרטיס לאומי", undefined, undefined]);
  assert.equal(offers[1].url, "https://bonus.leumi.co.il/product/cinema");
});

test("max: deals only, prices read from the subtitle", () => {
  const offers = maxOffers([
    { id: 1, alias: "benefit", title: "a", subtitle: "ב-328 ₪ במקום 390 ₪", url: "u1" },
    { id: 2, alias: "benefit", title: "b", subtitle: '1+1 החל מ-50 ₪, כולל סופ"ש', url: "u2" },
    { id: 3, alias: "benefit", title: "c", subtitle: "שובר בשווי 200 ₪ ב-170 ₪", url: "u3" },
    { id: 4, alias: "magazineArticle", title: "d" },
  ]);
  assert.deepEqual(offers.map((o) => [o.offer_id, o.pay, o.gets]), [["max:1", 328, 390], ["max:2", 50, null], ["max:3", 170, 200]]);
});

test("STYLE stores: prices from the card attributes, suggestions on an empty search ignored", async () => {
  const card = (href, attrs, inner = "") => `<a href="${href}" target="_self" class="benefit-card-link"><div class="product-thumb" ${attrs}>${inner}</div></a>`;
  const page = `<div class="benefit-grid">${[
    card("/?page=Benefit&amp;uuid=A", 'data-item-id="1" data-item-name="תו קנייה לרשת טיב טעם" data-item-brand="רעיונית - טיב טעם" data-item-category="רכישת שובר" data-item-price="220" data-item-original-price="250"'),
    card("/?page=Benefit&amp;uuid=B", 'data-item-name="שובר לחופשה" data-item-id="2" data-item-brand="אופקים" data-item-price="450" data-item-original-price="500"'),
    card("/?page=Benefit&amp;uuid=C", 'data-item-id="3" data-item-name="טיב טעם אונליין" data-item-brand="x"', '<div class="product-price-list"><span>10% הנחה</span></div>'),
  ].join("")}</div>`;
  const cards = styleResults(page);
  assert.deepEqual(cards.map((c) => [c.id, c.pay, c.gets, c.path]), [["1", 220, 250, "/?page=Benefit&uuid=A"], ["2", 450, 500, "/?page=Benefit&uuid=B"], ["3", null, null, "/?page=Benefit&uuid=C"]]);
  assert.match(cards[2].details, /10% הנחה/);
  assert.deepEqual(styleResults(`<div class="benefit-grid"><div class="benefit-grid-empty"></div>${card("/x", 'data-item-id="9" data-item-name="טיב טעם"')}</div>`), []);
  assert.throws(() => styleResults("<html>blocked</html>"), /blocked/);
  const category = `<h1 class="inline-block">חדש במועדון</h1><div class="benefit-list"><a href="/?page=content">x</a><a class="col-md-3" href="/?page=Benefit&amp;uuid=D&amp;category_id=105" target="_self"><div class="product-thumb" data-item-id="4" data-item-name="ההצגה" data-item-price="83" data-item-original-price="99"></div></a></div>`;
  assert.deepEqual(
    (({ section, cards }) => [section, cards.map((c) => [c.id, c.pay, c.gets, c.path])])(parseCategory(category)),
    ["חדש במועדון", [["4", 83, 99, "/?page=Benefit&uuid=D&category_id=105"]]],
  );
  const top = `<h1 class="main_title">חדש במועדון</h1><a href="?page=Benefit&amp;uuid=E" class="xcard-box item" data-item-id="5" data-item-name="שובר" data-item-price="170" data-item-original-price="200"><p class="xcard-content">לרכישה ב-₪170</p></a>`;
  assert.deepEqual(parseCategory(top).cards.map((c) => [c.id, c.pay, c.gets, c.details]), [["5", 170, 200, "לרכישה ב-₪170"]], "TOP puts the card on the link itself");
  const away = `<a href="https://elsewhere.example/pay" data-item-id="6" data-item-name="x"></a><a href="javascript:alert(1)" data-item-id="7" data-item-name="y"></a><a href="#" data-item-id="8"></a>`;
  const fetchPage = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(String(url).includes("page=category&id") ? away : `<a href="/?page=category&amp;id=1">c</a>`);
  try {
    assert.deepEqual((await amex.deals()).map((d) => [d.offer_id, d.url]), [["amex:6", "https://amex.style.co.il"], ["amex:7", "https://amex.style.co.il"]], "a card's link never leaves the store; a nameless one is no card");
  } finally {
    globalThis.fetch = fetchPage;
  }
});

const hotAnswer = JSON.parse(fs.readFileSync(new URL("./fixtures-hot.json", import.meta.url), "utf8"));
const hotRecords = hotAnswer.data.benefits.records;
const hotRecord = (id) => hotRecords.find((r) => r.id === id);
const hotPage = (records, metadata = {}) => new Response(JSON.stringify({ statusCode: 200, status: 1, data: { benefits: { records, metadata } } }));
const hotHome = (data) => `<script>var isHomePage=1;window.x={},HomePage = ${typeof data === "string" ? data : JSON.stringify(data)},GetMethods= {a:function(){}}</script>`;

/** Runs `run` with fetch stubbed and gives back the requests it made. */
async function withFetch(answer, run) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    return answer(new URL(url), calls.length);
  };
  try {
    await run(calls);
  } finally {
    globalThis.fetch = real;
  }
  return calls;
}

test("HOT: a regular price is pay, a הוטיותר price is bonus_pay, a percentage is no price", () => {
  const byId = Object.fromEntries(hot.toOffers(hotRecords).map((o) => [o.offer_id, o]));
  const regular = byId["hot:55234"];
  assert.deepEqual([regular.pay, regular.gets, regular.bonus_pay, regular.price_text], [80, 99.8, undefined, undefined]);
  assert.ok(regular.url.startsWith("https://www.hot.co.il/%D7%94%D7%98%D7%91%D7%94/55234/"));
  const tier = byId["hot:55369"];
  assert.deepEqual([tier.pay, tier.bonus_pay, tier.gets], [null, 52, 99.8]);
  assert.match(tier.details, /הוטיותר: רק למי שרוכש ב-2,500 ₪ ומעלה בכרטיס הוט \(52 ₪\)/);
  assert.equal(tier.price_text, "מחיר הוטיותר בלבד: 52 ₪");
  const percent = byId["hot:61620"];
  assert.deepEqual([percent.pay, percent.gets, percent.price_text], [null, null, "6.5% הנחה"]);
  assert.equal(byId["hot:57152"].brand, "חמת גדר");
});

test("HOT: a members-only price is not shown (synthetic: no such record was seen)", () => {
  for (const id of [55234, 55369]) {
    const [offer] = hot.toOffers([{ ...hotRecord(id), display_price_members_only: true, value: "רק 80 ₪" }]);
    assert.deepEqual([offer.pay, offer.gets, offer.bonus_pay], [null, null, undefined]);
    assert.equal(offer.price_text, "מחיר לחברים מחוברים בלבד");
    assert.doesNotMatch(JSON.stringify({ ...offer, offer_id: "", url: "" }), /80 ₪|52|99\.8/);
  }
});

test("HOT: junk values and bad records are left out, and the site's text can't steer the link", () => {
  const percent = { ...hotRecord(61620), cashback_description: "עד undefined% החזר" };
  for (const value of ["48", "null", ""]) {
    const [offer] = hot.toOffers([{ ...percent, value }]);
    assert.equal(offer.price_text, undefined);
    assert.equal(offer.details, "כולל כפל מבצעים");
  }
  const good = hotRecord(55234);
  const bad = [{ active: false }, { is_expired: true }, { id: "55234" }, { id: 1.5 }, { title: "" }, { title: null }, { title: "<b></b>" }];
  assert.deepEqual(hot.toOffers([...bad.map((change) => ({ ...good, ...change })), null]), []);
  const [odd] = hot.toOffers([{ ...good, title: `<img src=x onerror=a()>a / b ? c # "d" \ud800`, url: "https://evil.example", link: "https://evil.example" }]);
  assert.ok(odd.title.startsWith('a / b ? c # "d"'));
  const url = new URL(odd.url);
  assert.deepEqual([url.host, url.search, url.hash], ["www.hot.co.il", "", ""]);
  assert.ok(decodeURIComponent(url.pathname).startsWith("/הטבה/55234/"));
  assert.ok(decodeURIComponent(hot.toOffers([{ ...good, title: ".." }])[0].url).endsWith("/הטבה/55234/-"));
  assert.ok(decodeURIComponent(hot.toOffers([{ ...good, type: "1000", option_id: 7 }])[0].url).includes("/סחר/55234/7/"));
  assert.ok(decodeURIComponent(hot.toOffers([{ ...good, type: "1000" }])[0].url).includes("/הטבה/55234/"));
});

test("HOT: a benefit awaiting restocking is marked sold out, in search and in deals (synthetic flag)", async () => {
  const records = [{ ...hotRecord(55234), awaitingRestocking: true }, { ...hotRecord(57152), awaitingRestocking: false }];
  const stock = (offers) => offers.map((o) => [o.offer_id, o.in_stock]);
  const marked = [["hot:55234", false], ["hot:57152", undefined]];
  await withFetch(() => hotPage(records), async () => assert.deepEqual(stock(await hot.search("כרטיס")), marked));
  await withFetch(() => new Response(hotHome({ Sliders: [{ slider: { title: "חדש", benefits: records } }] })), async () => assert.deepEqual(stock(await hot.deals()), marked));
});

test("HOT search: the site's own request, at most 3 pages one at a time, none for a blank query", async () => {
  const first = await withFetch(() => new Response(JSON.stringify(hotAnswer)), async () => {
    assert.equal((await hot.search("סינמה סיטי")).length, 5);
  });
  assert.equal(first.length, 1);
  const { url, options } = first[0];
  assert.equal(url.origin + url.pathname, "https://api.hot.co.il/search/api/benefits/");
  assert.deepEqual([url.searchParams.get("query"), url.searchParams.getAll("fields"), url.searchParams.get("showHiddenBenefits"), url.searchParams.has("page")], ["סינמה סיטי", ["category", "benefit_title"], "false", false]);
  assert.ok(options.signal instanceof AbortSignal);
  let running = 0;
  const pages = await withFetch(
    async () => {
      assert.equal(++running, 1);
      await new Promise((r) => setImmediate(r));
      running--;
      return hotPage([hotRecord(55234)], { hasMoreResults: true });
    },
    () => hot.search("שופרסל"),
  );
  assert.deepEqual(pages.map((c) => c.url.searchParams.get("page")), [null, "2", "3"]);
  assert.equal((await withFetch(() => hotPage([]), async () => assert.deepEqual(await hot.search("  "), []))).length, 0);
  await withFetch(() => hotPage([]), async () => assert.deepEqual(await hot.search("אין"), []));
  await withFetch(() => hotPage(hotRecords, { isRecommendation: true }), async () => assert.deepEqual(await hot.search("אין"), []));
});

test("HOT search: a block, a failing page and an oversized answer reject, without a retry", async () => {
  for (const answer of [() => new Response("no", { status: 403 }), () => new Response("<html>challenge</html>"), () => new Response("null")]) {
    assert.equal((await withFetch(answer, () => assert.rejects(hot.search("x1"), /blocked/))).length, 1);
  }
  const moved = () => new Response("", { status: 301, headers: { Location: "https://cms.hot.co.il/" } });
  const redirected = await withFetch(moved, () => assert.rejects(hot.search("x1"), /HTTP 301/));
  // The stub answers 301 whatever is asked; only this option stops the real fetch from following it.
  assert.deepEqual(redirected.map((c) => c.options.redirect), ["manual"]);
  const second = (url, n) => {
    if (n > 1) throw new DOMException("timed out", "TimeoutError");
    return hotPage([hotRecord(55234)], { hasMoreResults: true });
  };
  await withFetch(second, () => assert.rejects(hot.search("x1"), /timed out/));
  await withFetch(() => new Response("x".repeat(2 * 1024 * 1024 + 1)), () => assert.rejects(hot.search("x1"), /larger than/));
});

test("HOT failing is listed under skipped and the other sources still answer", async () => {
  const other = { name: "other", search: async () => [{ source: "other", title: "סינמה סיטי", pay: 1 }] };
  await withFetch(() => new Response("no", { status: 403 }), async () => {
    const result = await find({ need: "סינמה סיטי" }, [hot, other]);
    assert.deepEqual(result.offers.map((o) => o.source), ["other"]);
    assert.deepEqual(result.skipped, [{ source: "מועדון הוט", reason: "HTTP 403 (blocked)" }]);
  });
});

test("HOT deals: the home page's sliders and categories, each offer once per section", async () => {
  const [a, b, c] = [hotRecord(55234), hotRecord(61620), hotRecord(57152)];
  const home = {
    Sliders: [
      { slider: { title: "חדש", benefits: [a, a], main_category: { title: "בילוי", related_benefits: [a, b] }, sub_categories: [{ title: "ריק", related_benefits: [] }, { title: "צפון", related_benefits: [c] }] } },
      { slider: { title: "חדש", benefits: [a] } },
    ],
  };
  const calls = await withFetch(() => new Response(hotHome(home)), async () => {
    assert.deepEqual((await hot.deals()).map((d) => [d.offer_id, d.sections]), [["hot:55234", ["חדש", "בילוי"]], ["hot:61620", ["בילוי"]], ["hot:57152", ["צפון"]]]);
  });
  assert.deepEqual(calls.map((x) => x.url.href), ["https://www.hot.co.il/"]);
  for (const page of ["<html>challenge</html>", "HomePage={}", hotHome("{bad}"), hotHome({}), hotHome({ Sliders: [] })]) {
    assert.throws(() => hot.parseHome(page), /blocked or site change/);
  }
});

// Three cards cut from a real search for "קולנוע" (2026-12-25); the last is sold out and carries no price.
const powercardSearch = fs.readFileSync(new URL("./fixtures-powercard.html", import.meta.url), "utf8");
const POWERCARD = "https://powercard.style.co.il";

test("PowerCard search: the saved answer's prices and values, from the store's own search page", async () => {
  const calls = await withFetch(() => new Response(powercardSearch), async () => {
    const offers = await powercard.search("קולנוע");
    assert.deepEqual(
      offers.map((o) => [o.offer_id, o.source, o.title, o.brand, o.pay, o.gets]),
      [
        ["powercard:26974", "PowerCard", "כרטיס זוגי+פופקורן ושתיה", "סינמה סיטי", 105, 144],
        ["powercard:42408", "PowerCard", "כרטיס יחיד לסרט רגיל", "הוט סינמה", 40, 46],
        ["powercard:37472", "PowerCard", "כרטיסיית 5 סרטים VOD", "סינמטק תל אביב", null, null],
      ],
    );
    assert.equal(offers[0].url, `${POWERCARD}/?page=Benefit&uuid=ae416f4a-21b2-4efe-8700-5a9c5ff5`);
  });
  assert.deepEqual(calls.map((c) => c.url.href), [`${POWERCARD}/?page=s&s=${encodeURIComponent("קולנוע")}`]);
});

test("PowerCard: an empty search is [], a blocked, unknown or failing answer rejects", async () => {
  const answers = (answer) => (run) => withFetch(answer, run);
  await answers(() => new Response('<div class="benefit-grid"><div class="benefit-grid-empty"></div></div>'))(async () => assert.deepEqual(await powercard.search("אין"), []));
  await answers(() => new Response("<html>challenge</html>"))(() => assert.rejects(powercard.search("שובר"), /blocked/));
  await answers(() => new Response('<div class="benefit-grid"></div>'))(() => assert.rejects(powercard.search("שובר"), /unexpected answer/));
  for (const status of [403, 500]) {
    await answers(() => new Response("no", { status }))(() => assert.rejects(powercard.search("שובר"), new RegExp(`HTTP ${status}`)));
  }
  const timeout = () => {
    throw new DOMException("timed out", "TimeoutError");
  };
  await answers(timeout)(async () => {
    const result = await find({ need: "שובר" }, [powercard]);
    assert.deepEqual(result.skipped, [{ source: "PowerCard", reason: "timed out" }]);
  });
});

test("PowerCard: links never leave the store", async () => {
  const cards = ["https://elsewhere.example/pay", "javascript:alert(1)", "?page=Benefit&amp;uuid=A"].map((href, i) => `<a href="${href}" data-item-id="${i}" data-item-name="שובר"></a>`);
  await withFetch(() => new Response(`<div class="benefit-grid">${cards.join("")}</div>`), async () => {
    assert.deepEqual((await powercard.search("שובר")).map((o) => o.url), [POWERCARD, POWERCARD, `${POWERCARD}/?page=Benefit&uuid=A`]);
  });
});

test("PowerCard deals: each category page, an offer in two sections once, no categories rejects", async () => {
  const card = (id) => `<a href="/?page=Benefit&amp;uuid=${id}" data-item-id="${id}" data-item-name="שובר" data-item-price="50"></a>`;
  const pages = { 7: `<h1>מזון</h1>${card(1)}`, 16: `<h1>אטרקציות</h1>${card(1)}${card(2)}` };
  const index = '<a href="/?page=category&amp;id=7">a</a><a href="/?page=category&amp;id=16">b</a>';
  const calls = await withFetch((url) => new Response(pages[url.searchParams.get("id")] ?? index), async () => {
    assert.deepEqual((await powercard.deals()).map((d) => [d.offer_id, d.sections]), [["powercard:1", ["מזון", "אטרקציות"]], ["powercard:2", ["אטרקציות"]]]);
  });
  assert.deepEqual(calls.map((c) => c.url.href), ["", "&id=7", "&id=16"].map((q) => `${POWERCARD}/?page=category${q}`));
  await withFetch(() => new Response("<html></html>"), () => assert.rejects(powercard.deals(), /no categories/));
});

test("PowerCard is registered, and only its note speaks of a PowerCard card", () => {
  assert.ok(SOURCES.includes(powercard));
  assert.match(powercard.status().note, /a PowerCard card may be needed/);
  assert.equal(isracard.status().note, "public catalog; buy on the site with a card login");
});

test("HOT: every tier record states its condition, also with no price shown; others none", () => {
  const tier = hotRecord(55369);
  const conditions = hot.toOffers([tier, { ...tier, display_price_members_only: true }, hotRecord(55234)]).map((o) => o.bonus_condition);
  assert.match(conditions[0], /2,500/);
  assert.deepEqual(conditions, [conditions[0], conditions[0], undefined]);
});

test("Leumi, HOT and max say when their own limit cut a search, and only then", async () => {
  const leumi = async (pages) => {
    let found;
    await withFetch(
      (url, n) => (url.pathname === "/" ? new Response(null, { headers: [["Set-Cookie", "bonus_session=s"], ["Set-Cookie", "XSRF-TOKEN=t"]] }) : new Response(JSON.stringify({ status_code: 0, products: [], has_more: n < pages || pages > 3 ? "Y" : "N" }))),
      async () => (found = await leumiSearch("שובר")),
    );
    return found.cut;
  };
  // The first call of the first run is the session's HEAD, so page p is call p + 1.
  assert.equal(await leumi(4), "first 3 pages");
  assert.equal(await leumi(1), undefined);

  for (const [more, cut] of [[true, "first 3 pages"], [false, undefined]]) {
    await withFetch(() => hotPage([hotRecord(55234)], { hasMoreResults: more }), async () => assert.equal((await hot.search("שופרסל")).cut, cut));
  }

  for (const [count, cut] of [[50, "first 50 results; there may be more"], [49, undefined]]) {
    const searchItems = Array.from({ length: count }, (_, id) => ({ id, alias: "benefit", title: "a", subtitle: "" }));
    await withFetch(() => new Response(JSON.stringify({ returnCode: 0, result: { searchItems } })), async () => assert.equal((await maxSearch("שובר")).cut, cut));
  }
});
