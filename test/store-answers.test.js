import test from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import * as htzone from "../src/sources/htzone.js";
import * as max from "../src/sources/max.js";
import * as pais from "../src/sources/pais.js";
import { yours } from "../src/sources/finiti.js";
import * as leumi from "../src/sources/leumi.js";
import { amex } from "../src/sources/style.js";
import { cal } from "../src/sources/cal.js";
import { beyachad } from "../src/sources/nofshonit.js";
import * as hot from "../src/sources/hot.js";
import { find } from "../src/server.js";

/** Every fetch answers with this body. */
const serve = (t, body, init) => t.mock.method(globalThis, "fetch", async () => new Response(typeof body === "string" ? body : JSON.stringify(body), init));
const maxAnswer = (searchItems) => ({ returnCode: 0, result: { searchItems } });
const htzoneAnswer = (products) => ({ result: { content: [{ type: "text", text: JSON.stringify({ products }) }] } });
const benefit = { alias: "benefit", id: 1, title: "שובר", subtitle: "ב-40 ₪ במקום 50 ₪", url: "https://www.max.co.il/benefits/1" };
const UNEXPECTED = /unexpected answer/;

function tempData(t) {
  const before = process.env.DATA_DIR;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-"));
  t.after(() => {
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
    if (before === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = before;
  });
}

test("max: a changed answer is an error", async (t) => {
  const { alias, ...noAlias } = benefit;
  const { title, ...noTitle } = benefit;
  for (const body of [{ returnCode: 0 }, { returnCode: 0, result: { items: [] } }, maxAnswer(null), maxAnswer([noAlias]), maxAnswer([noTitle]), "<html>Request Rejected</html>"]) {
    serve(t, body);
    await assert.rejects(max.search("שובר"), UNEXPECTED, JSON.stringify(body));
  }
});

test("max: refusals, HTTP errors and timeouts keep their messages", async (t) => {
  serve(t, { returnCode: 7, rcDesc: "לא זמין" });
  await assert.rejects(max.search("שובר"), /לא זמין/);
  serve(t, "down", { status: 503 });
  await assert.rejects(max.search("שובר"), /HTTP 503/);
  t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException("aborted", "TimeoutError");
  });
  await assert.rejects(max.search("שובר"), { name: "TimeoutError" });
});

test("max: a real empty result stays empty", async (t) => {
  for (const items of [[], [{ alias: "article", id: 2 }]]) {
    serve(t, maxAnswer(items));
    assert.deepEqual(await max.search("אין כזה"), []);
  }
});

test("Hitechzone: a product without a title is an error", async (t) => {
  serve(t, htzoneAnswer([{ id: 1, name: "שובר" }]));
  await assert.rejects(htzone.search("שובר"), UNEXPECTED);
});

test("a changed store is listed under skipped; an empty one is not", async (t) => {
  serve(t, {});
  assert.deepEqual((await find({ need: "שובר" }, [max, htzone])).skipped.map((s) => s.source).sort(), [htzone.name, max.name].sort());
  t.mock.method(globalThis, "fetch", async (url) => new Response(JSON.stringify(String(url).includes("max.co.il") ? maxAnswer([]) : htzoneAnswer([]))));
  assert.deepEqual((await find({ need: "שובר" }, [max, htzone])).skipped, []);
});

for (const [source, home, domain, answer] of [
  [max, "https://www.max.co.il", "max.co.il", (url) => maxAnswer([{ ...benefit, url }])],
  [htzone, "https://www.htzone.co.il", "htzone.co.il", (url) => htzoneAnswer([{ title: "שובר", url }])],
]) {
  const offer = async (t, url) => {
    serve(t, answer(url));
    return (await source.search("שובר"))[0];
  };

  test(`${source.name}: an https link on the store's domain is kept`, async (t) => {
    for (const url of [`${home}/item/1`, `https://shop.${domain}/1`, `https://${domain}/1`]) assert.equal((await offer(t, url)).url, url);
    assert.equal((await offer(t, "/item/1")).url, `${home}/item/1`);
  });

  test(`${source.name}: any other link is replaced by the store's page`, async (t) => {
    const links = ["https://evil.example/x", `http://www.${domain}/1`, "javascript:alert(1)", "//evil.example/x", `https://www.${domain}@evil.example/`, `https://evil${domain}/`, "https://[", "", undefined, null, 5, [`${home}/1`]];
    for (const url of links) assert.equal((await offer(t, url)).url, home, String(url));
  });
}

test("Hitechzone: a foreign address does not come back inside offer_id", async (t) => {
  serve(t, htzoneAnswer([{ title: "שובר א", url: "https://evil.example/a" }, { title: "שובר ב", url: "https://evil.example/b" }]));
  assert.deepEqual((await htzone.search("שובר")).map((o) => [o.offer_id, o.url]), [["htzone:שובר א", "https://www.htzone.co.il"], ["htzone:שובר ב", "https://www.htzone.co.il"]]);
});

// A store price of 50, with the face value the text states above it, at it, below it, and with no price at all.
const VALUES = [[50, 60, 60], [50, 50, null], [50, 40, null], [null, 40, 40]];

test("max, Hitechzone and Pais: gets is null unless it is above pay", async (t) => {
  tempData(t);
  for (const [pay, value, gets] of VALUES) {
    serve(t, maxAnswer([{ ...benefit, subtitle: `${pay ? `ב-${pay} ₪ ` : ""}במקום ${value} ₪` }]));
    assert.deepEqual((await max.search("שובר")).map((o) => [o.pay, o.gets]), [[pay, gets]]);
    serve(t, htzoneAnswer([{ id: 1, title: `שובר במקום ${value} ₪`, price: pay }]));
    assert.deepEqual((await htzone.search("שובר")).map((o) => [o.pay, o.gets]), [[pay, gets]]);
    const item = { id: 1, title: `שובר בשווי ${value} ₪`, details: "", price: pay ? `${pay} ₪` : "", url: "https://paisplus.co.il/product/1", categories: [] };
    fs.writeFileSync(path.join(process.env.DATA_DIR, "pais.json"), JSON.stringify({ refreshed: new Date().toISOString(), items: [item] }));
    assert.deepEqual((await pais.search("שובר")).map((o) => [o.pay, o.gets]), [[pay, gets]]);
  }
});

const VARIANTS = [
  { barCode: "1", name: "above", price: 50, giftCardValue: 60 },
  { barCode: "2", name: "equal", price: 50, giftCardValue: 50 },
  { barCode: "3", name: "below", price: 50, giftCardValue: 40 },
];

test("ביחד בשבילך: a gift card worth no more than its price has no gets, in search and in buy", async (t) => {
  tempData(t);
  const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(path.join(process.env.DATA_DIR, "beyachad.json"), JSON.stringify({ id: "000000018", key }));
  t.after(() => beyachad.logout());
  assert.deepEqual(beyachad.offersFromCategory({ categoryId: 2, categoryName: "שובר", variants: VARIANTS }).map((o) => o.gets), [60, null, null]);
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = new URL(url).pathname.replace("/api", "");
    const data = p === "/category/GetCategoryProducts" ? { categoryId: 2, categoryName: "שובר", variants: VARIANTS } : p === "/shoppingBasket/getCart" ? [] : {};
    return new Response(JSON.stringify({ status: true, data }));
  });
  const bought = [];
  for (const v of VARIANTS) bought.push((await beyachad.addToCart(`beyachad:2:${v.barCode}`, 2)).gets);
  assert.deepEqual(bought, [120, null, null]);
});

test("שלך: buy has no gets unless the market price is above the club price", async (t) => {
  tempData(t);
  t.after(() => yours.logout());
  const page = {
    evaluate: async (fn, args) => (args ? { status: 200, text: JSON.stringify({ status_code: 0 }) } : "test-agent"),
    context: () => ({ cookies: async () => [{ domain: ".yours.co.il", name: "XSRF-TOKEN", value: "x" }] }),
  };
  await yours.login({ id: "18" }, async () => ({ page, device: "d", close: async () => {} }));
  const prices = [60, 50, 40].map((market_price, i) => ({ pricelist_price_id: i + 1, pricelist_name: "שובר", club_price: 50, market_price }));
  t.mock.method(globalThis, "fetch", async (url) => {
    const answer = new URL(url).pathname === "/product/1" ? { status_code: 0, product: { checkout_type_id: 1, prices } } : { status_code: 0, member: {} };
    return new Response(JSON.stringify(answer));
  });
  await yours.finishLogin({ code: "1234" });
  assert.deepEqual((await yours.addToCart("yours:1", 1)).choose_one_of.map((o) => o.gets), [60, null, null]);
  const bought = [];
  for (const id of [1, 2, 3]) bought.push((await yours.addToCart(`yours:1:${id}`, 2)).gets);
  assert.deepEqual(bought, [120, null, null]);
});

test("Leumi: an answer without products is an error; an empty list is not", async (t) => {
  let answer;
  t.mock.method(globalThis, "fetch", async (url, { method }) =>
    method === "HEAD"
      ? new Response(null, { headers: [["Set-Cookie", "bonus_session=a"], ["Set-Cookie", "XSRF-TOKEN=b"]] })
      : new Response(JSON.stringify(answer)));
  answer = { status_code: 0, items: [] };
  await assert.rejects(leumi.search("שובר"), UNEXPECTED);
  answer = { status_code: 0, products: [] };
  assert.deepEqual(await leumi.search("שובר"), []);
});

test("שלך: an answer without products is an error; an empty list is not", async (t) => {
  t.after(() => yours.logout());
  let answer;
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(answer), { headers: { "Set-Cookie": "XSRF-TOKEN=x" } }));
  answer = { status_code: 0, items: [] };
  await assert.rejects(yours.search("שובר"), UNEXPECTED);
  answer = { status_code: 0, products: [] };
  assert.deepEqual(await yours.search("שובר"), []);
});

test("ביחד בשבילך: an answer without data is an error; null and an empty list are not", async (t) => {
  tempData(t);
  const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(path.join(process.env.DATA_DIR, "beyachad.json"), JSON.stringify({ id: "000000018", key }));
  t.after(() => beyachad.logout());
  let found;
  t.mock.method(globalThis, "fetch", async (url) =>
    new Response(JSON.stringify(String(url).includes("/search/GetSearchData") ? { status: true, ...found } : { status: true, data: {} })));
  found = { results: [] };
  await assert.rejects(beyachad.search("שובר"), UNEXPECTED);
  for (const data of [null, []]) {
    found = { data };
    assert.deepEqual(await beyachad.search("שובר"), []);
  }
});

test("STYLE: a results grid with no card and no empty marker is an error", async (t) => {
  serve(t, '<div class="benefit-grid"><div class="renamed-card"></div></div>');
  await assert.rejects(amex.search("שובר"), UNEXPECTED);
  serve(t, '<div class="benefit-grid"><div class="benefit-grid-empty"></div></div>');
  assert.deepEqual(await amex.search("שובר"), []);
});

test("Cal: results counted but none read is an error", async (t) => {
  const page = (count) => `<div>נמצאו <strong> <span class="animate-count">\n  ${count}  </span> תוצאות </strong></div>`;
  serve(t, page(2));
  await assert.rejects(cal.search("שובר"), UNEXPECTED);
  serve(t, page(0));
  assert.deepEqual(await cal.search("שובר"), []);
});

const hotAnswer = (records) => ({ statusCode: 200, status: 1, data: { benefits: { records, metadata: {} } } });

test("HOT: records with no readable id and title are an error", async (t) => {
  for (const records of [[{ benefit_id: 1, title: "שובר" }], [{ id: 1, name: "שובר" }]]) {
    serve(t, hotAnswer(records));
    await assert.rejects(hot.search("שובר"), UNEXPECTED, JSON.stringify(records));
  }
});

test("HOT: only inactive or expired benefits stay empty", async (t) => {
  serve(t, hotAnswer([{ id: 1, title: "שובר", active: false }, { id: 2, title: "שובר", is_expired: true }]));
  assert.deepEqual(await hot.search("שובר"), []);
});

test("HOT: an empty list stays empty", async (t) => {
  serve(t, hotAnswer([]));
  assert.deepEqual(await hot.search("שובר"), []);
});
