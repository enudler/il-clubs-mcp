import test from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { correctName, faceValue, israelDate, rank, relevance, saving, shekels, terms } from "../src/rank.js";
import { parseCards } from "../src/sources/pais.js";
import { toOffers as toLeumi } from "../src/sources/leumi.js";
import { behatsdaa, beyachad } from "../src/sources/nofshonit.js";
const { offersFromCategory } = behatsdaa;
import { createServer, dueRows, find, tidyVouchers } from "../src/server.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { dealsOf } from "../src/deals.js";

test("prices and face values come out of club text", () => {
  assert.equal(shekels("החל מ-1,250.50 ₪"), 1250.5);
  assert.equal(shekels("מחיר לחברים מחוברים בלבד"), null);
  assert.equal(faceValue("שובר בשווי 200 ₪ לרשת"), 200);
  assert.equal(faceValue("ב-39 ₪ במקום 49 ₪"), 49);
  assert.equal(faceValue("כרטיס לסרט"), null);
});

test("rank puts the biggest saving first, then cheapest, unknown price last, and drops what is over budget", () => {
  const ranked = rank([
    { offer_id: "a", pay: null, gets: null },
    { offer_id: "b", pay: 90, gets: 100 },
    { offer_id: "c", pay: 30, gets: null },
    { offer_id: "d", pay: 160, gets: 200 },
    { offer_id: "e", pay: 500, gets: 1000 },
    { offer_id: "f", pay: 20, gets: 10 },
  ], 300);
  assert.deepEqual(ranked.map((o) => o.offer_id), ["d", "b", "f", "c", "a"]);
  assert.equal(ranked[0].saving_pct, 20);
  assert.equal(ranked.find((o) => o.offer_id === "f").saving_pct, null);
  const claims = rank([
    { offer_id: "course", title: "קורס שוק ההון", details: "מכללה", pay: 299, gets: 6900 },
    { offer_id: "half", title: "שובר", pay: 50, gets: 100 },
    { offer_id: "voucher", title: "שובר ללופה", details: "לרכישה ב-₪19 בשווי ₪100", pay: 19, gets: 100 },
  ]);
  assert.deepEqual(claims.map((o) => [o.offer_id, o.saving_pct, o.saving_doubtful ?? false]), [["voucher", 81, false], ["half", 50, false], ["course", 96, true]], "96% off a list price is doubtful; a stated value is believed");
});

test("search keeps the offers that name the query, under any of its names, best match first: the two searches reported from real use", async () => {
  const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures-search.json", import.meta.url)));
  const search = async (need, min_match) => {
    const bySource = Map.groupBy(fixture[need], (o) => o.source);
    return find({ need, min_match }, [...bySource].map(([name, offers]) => ({ name, search: async () => offers })));
  };

  const wolt = (await search("וולט")).offers;
  assert.ok(wolt.slice(0, 5).every((o) => /wolt|^וולט/i.test(o.title)), wolt.slice(0, 5).map((o) => o.title).join(" | "));
  assert.deepEqual(wolt.slice(0, 10).filter((o) => /וולטר|כיסא|\d וולט|walty|haat/i.test(o.title)).map((o) => o.title), []);
  const soldOut = wolt.findIndex((o) => o.in_stock === false);
  assert.ok(soldOut > 0 && wolt.slice(0, soldOut).every((o) => o.match === "brand"), "sold out comes after every offer of the brand");

  const { offers: cinema, note } = await search("סינמה סיטי");
  assert.ok(["pais:31164", "pais:31165"].every((id) => cinema.some((o) => o.offer_id === id)));
  const singles = cinema.filter((o) => (o.units ?? 1) === 1 && /כרטיס/.test(o.title));
  assert.ok(singles.slice(0, 5).some((o) => o.offer_id === "pais:31164"), "Pais's all-week ticket is among the five best single tickets");
  const popcorn = cinema.filter((o) => /פופקורן בסינמה/.test(o.title));
  assert.ok(popcorn.length && popcorn.every((o) => o.gets == null), "popcorn alone borrows no ticket's value");
  assert.equal(cinema.find((o) => o.offer_id === "pais:31164").gets_estimated, true);
  assert.match(note, /min_match/, "the details-only matches are left out by default and the note says how to see them");
  assert.ok((await search("סינמה סיטי", "brand")).offers.every((o) => o.match === "brand"));
  assert.deepEqual(cinema.filter((o) => /קריוס|חנן הגנן|לייזר סיטי|הוט סינמה/.test(o.title)).map((o) => o.title), []);
  assert.equal(relevance({ title: "שובר בשווי 100 ₪ לוולט" }, "וולט"), 3, "a price before the name is not volts");
});

test("terms come out of the offer's words, and only what the words say", () => {
  const t = (details, title = "כרטיס", pay = 50) => terms({ title, details, pay });
  assert.deepEqual(t('1+1 החל מ-50 ₪, כולל סופ"ש וחג'), { weekend_ok: true, holidays_ok: true, units: 2, pay_per_person: 25 });
  assert.deepEqual(t('לא כולל סופ"ש וחג'), { weekend_ok: false, holidays_ok: false });
  assert.deepEqual(t("לא כולל 3D ו-VIP. בתוספת 4.9 ₪ להזמנה באתר"), { exclusions: "3D ו-VIP", extra_fees: 4.9 });
  assert.deepEqual(t("", "סינמה סיטי - כרטיס יחיד לסרט למימוש בימי חמישי בלבד"), { valid_days: ["thursday"] });
  assert.deepEqual(t("4 כרטיסים לסרט", "חבילה משפחתית", 220), { units: 4, pay_per_person: 55 });
  assert.deepEqual(t("למימוש באפליקציה אזל המלאי · לא מוריד מזכאות"), { in_stock: false, counts_toward_quota: false, redeem: "app" });
  assert.deepEqual(t("משחק שישי שבת וחגים"), { weekend_ok: true, holidays_ok: true });
  assert.deepEqual(t("לרכישה באפליקציית כאל · כולל חגיגה"), {});
  assert.deepEqual(t("לא תקף בימי שישי, שבת וחג. עד 4 כרטיסים"), { weekend_ok: false, holidays_ok: false });
  assert.deepEqual(t('אינו כולל סופ"ש'), { weekend_ok: false });
  assert.deepEqual(t("מלא שבת"), {}, "a word ending in לא is not a negation");
});

test("a club offer whose monthly limit was bought this month says so and goes after the ones still open", async (t) => {
  tempData(t);
  const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(path.join(process.env.DATA_DIR, "beyachad.json"), JSON.stringify({ id: "000000018", key }));
  const month = israelDate().slice(0, 7);
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = new URL(url).pathname.replace(/^\/api/, "");
    const data = {
      "/users/authenticate": { firstName: "דנה" },
      "/search/GetSearchData": [{ categoryId: 1, categoryName: "תן ביס" }],
      "/category/GetCategoryProducts": { categoryId: 1, categoryName: "תן ביס", variants: [
        { barCode: "a", name: "100 ₪", price: 72, giftCardValue: 100, monthlyLimit: 1 },
        { barCode: "b", name: "200 ₪", price: 150, giftCardValue: 200, monthlyLimit: 2 },
      ] },
      "/purchases/purchaseHistory": { variants: [
        { variantBarCode: "a", quantity: 1, orderDate: `${month}-01T10:00:00` },
        { variantBarCode: "b", quantity: 1, orderDate: "2020-01-01T10:00:00" },
      ] },
    }[p];
    return new Response(JSON.stringify({ status: true, data }));
  });
  const { offers } = await find({ need: "תן ביס" }, [beyachad]);
  assert.deepEqual(offers.map((o) => [o.offer_id, o.quota.used_this_month, o.quota.remaining]), [["beyachad:1:b", 0, 2], ["beyachad:1:a", 1, 0]], "the 28% offer is used up, so the 25% one comes first");
  assert.match(offers[0].quota.resets_at, /^\d{4}-\d{2}-01$/);
});

test("pais cards parse, cards without a price keep an empty price", () => {
  const card = '<a data-id="7" class="card-item regular" href="/product/7"><h3 class="card-title">A &amp; B</h3>' +
    '<p class="card-sub-title"><p>sub</p></p><div class="card-footer"><div class="price-number">39 ₪</div>';
  const cards = parseCards("x" + card + card.replace("price-number", "none"));
  assert.deepEqual(cards.map((c) => [c.id, c.title, c.details, c.price]), [[7, "A & B", "sub", "39 ₪"], [7, "A & B", "sub", ""]]);
});

test("pais search ignores the apostrophe and HTML codes in names", async (t) => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-test-"));
  t.after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));
  const item = { id: 1, title: "תו קנייה בשווי 200 ₪ לרשת מקדונלד&#x27;ס", details: "", price: "165 ₪", url: "u", categories: [] };
  fs.writeFileSync(path.join(process.env.DATA_DIR, "pais.json"), JSON.stringify({ refreshed: new Date().toISOString(), items: [item] }));
  const pais = await import("../src/sources/pais.js");
  for (const need of ["מקדונלדס", "מקדונלד'ס", "מקדונלד׳ס"]) {
    assert.deepEqual((await pais.search(need)).map((o) => [o.title, o.pay, o.gets]), [["תו קנייה בשווי 200 ₪ לרשת מקדונלד'ס", 165, 200]]);
  }
});

test("a בהצדעה category becomes one offer per variant in stock, or one offer from its lowest price", () => {
  const offers = offersFromCategory({
    categoryId: 12, categoryName: "שופרסל", shortDescription: "<p>תו קניה</p>",
    variants: [
      { barCode: "10-1", name: "100 ₪", price: 85, giftCardValue: 100, monthlyLimit: 2, yearlyLimit: -1 },
      { barCode: "10-2", name: "200 ₪", price: 170, giftCardValue: 200, isEmpty: true },
      { barCode: "10-3", name: "כרטיס", price: 38, giftCardValue: null, kupaPrice: 49 },
    ],
  });
  assert.deepEqual(offers.map((o) => [o.offer_id, o.pay, o.gets, o.limits]), [["behatsdaa:12:10-1", 85, 100, "2 per month"], ["behatsdaa:12:10-3", 38, 49, ""]]);
  const plain = offersFromCategory({ categoryId: 13, categoryName: "סרט", prices: [45, 39] });
  assert.deepEqual(plain.map((o) => [o.offer_id, o.pay, o.gets]), [["behatsdaa:13", 39, null]]);
  assert.equal(offersFromCategory({ categoryId: 14, description: "החל מ-38 ₪" })[0].pay, 38);
  assert.equal(offersFromCategory({ categoryId: 15, description: "21-22/12/2026" })[0].pay, null);
});

test("find keeps the offers of the sources that answered and lists the ones that failed", async () => {
  const ok = { name: "ok", search: async () => [{ offer_id: "ok:1", pay: 80, gets: 100 }] };
  const broken = { name: "broken", search: async () => { throw new Error("signed out"); } };
  const result = await find({ need: "x" }, [ok, broken]);
  assert.deepEqual(result.offers.map((o) => o.offer_id), ["ok:1"]);
  assert.deepEqual(result.skipped, [{ source: "broken", reason: "signed out" }]);
});

const tempData = (t) => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-test-"));
  t.after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));
  behatsdaa.logout();
  beyachad.logout();
  return path.join(process.env.DATA_DIR, "behatsdaa.json");
};

test("a refused בהצדעה login is tried once, even for parallel calls, and not again during the cool-off", async (t) => {
  const file = tempData(t);
  const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(file, JSON.stringify({ id: "000000018", key }));
  let logins = 0;
  t.mock.method(globalThis, "fetch", async () => {
    logins++;
    return new Response(JSON.stringify({ status: false, errorDescription: "key refused" }));
  });
  const results = await Promise.allSettled([behatsdaa.search("x"), behatsdaa.vouchers()]);
  assert.ok(results.every((r) => r.status === "rejected"));
  await assert.rejects(behatsdaa.search("x"), /not retrying/);
  assert.equal(logins, 1);
  assert.equal(behatsdaa.status().login_failed, "בהצדעה: key refused");
});

test("בהצדעה sign-in: the SMS code goes through the club's page, then the server's key is saved only if the club accepts it", async (t) => {
  const file = tempData(t);
  let registered = null;
  let keyAccepted = false;
  let closed = 0;
  const pageCalls = [];
  const open = async (id) => ({
    api: async (apiPath, init = {}) => {
      pageCalls.push([apiPath, init.native ?? false]);
      if (apiPath.startsWith("/users/validateLoginBySms")) {
        return apiPath.includes("code=1234&") ? { status: true, data: { firstName: "דנה", identityNumber: "000000018" } } : { status: false, errorDescription: "קוד שגוי" };
      }
      assert.equal(init.body.memberId, "");
      registered = crypto.createPublicKey({ key: Buffer.from(init.body.publicKey, "base64"), format: "der", type: "spki" });
      return { status: true, data: true };
    },
    close: async () => closed++,
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(init.headers.native, "true");
    const signed = Buffer.from(body.PaylodBiometricToken, "base64");
    assert.ok(crypto.verify("sha256", signed, registered, Buffer.from(body.PrivateBiometricToken, "base64")));
    assert.ok(Math.abs(Number(signed) - Date.now() / 1000) < 5);
    assert.deepEqual([body.Id, body.LoginType], ["000000018", 8]);
    return new Response(JSON.stringify(keyAccepted ? { status: true, data: { firstName: "דנה" } } : { status: false, errorDescription: "אימות נכשל" }));
  });

  const askedFor = [];
  const presses = [1, 2].map(() => behatsdaa.login({ id: "18" }, (id) => (askedFor.push(id), open(id))));
  const [opened, again] = await Promise.all(presses);
  assert.deepEqual(askedFor, ["000000018"], "a second press while the SMS is on its way sends no second code");
  assert.equal(opened, again);
  assert.equal(opened.next.field.name, "code");
  await assert.rejects(behatsdaa.finishLogin({ code: "9999" }), /קוד שגוי/);
  assert.ok(behatsdaa.pendingLogin(), "a wrong code can be typed again");
  assert.equal(closed, 0);

  await assert.rejects(behatsdaa.finishLogin({ code: "1234" }), /לא קיבל את המפתח/);
  assert.equal(fs.existsSync(file), false);
  assert.equal(behatsdaa.pendingLogin(), null);
  assert.equal(closed, 1);

  keyAccepted = true;
  await behatsdaa.login({ id: "18" }, open);
  const [first, second] = [behatsdaa.finishLogin({ code: "1234" }), behatsdaa.finishLogin({ code: "1234" })];
  assert.equal(first, second);
  assert.deepEqual(await first, { who: "דנה" });
  assert.deepEqual(pageCalls.at(-1), ["/users/UpdateBiometricToken", true]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8"))).sort(), ["id", "key"]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(closed, 2);
  assert.deepEqual(behatsdaa.status(), { ready: true, signed_in: true, who: "דנה" });
  await behatsdaa.check();

  const other = path.join(process.env.DATA_DIR, "beyachad.json");
  fs.writeFileSync(other, "{}");
  assert.equal(beyachad.status().ready, true, "each club reads its own key file");
  behatsdaa.logout();
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(other), true, "signing out of one club keeps the other");
  assert.equal(beyachad.status().signed_in, false, "the clubs share no session");
});

test("ביחד בשבילך buy: a variant choice and event seats come before any change, `only` leaves the item alone in the cart; a dropped session signs in again once, a payment never", async (t) => {
  tempData(t);
  const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(path.join(process.env.DATA_DIR, "beyachad.json"), JSON.stringify({ id: "000000018", key }));
  let rows = [{ categoryId: 1, categoryName: "שופרסל", quantity: 1, variant: { barCode: "9", name: "100 ₪", price: 85 } }];
  let dropped = 0;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/api/, "");
    calls.push(p);
    // The second dropped call answers while the first one's new sign-in is still under way.
    if (dropped && p !== "/users/authenticate") {
      await new Promise((r) => setTimeout(r, dropped-- === 1 ? 20 : 0));
      return new Response("", { status: 401 });
    }
    const json = (data) => new Response(JSON.stringify({ status: true, data }));
    if (p === "/users/authenticate") return new Promise((r) => setTimeout(() => r(json({ firstName: "דנה" })), 50));
    if (p === "/users/getCurrentUser") return json({ hasPinCode: true });
    if (p === "/category/GetCategoryProducts") return json({ categoryId: 2, categoryName: "סרט", variants: [{ barCode: "3", name: "יחיד", price: 30 }, { barCode: "4", name: "זוגי", price: 55 }] });
    if (p === "/shoppingBasket/getCart") return json(rows);
    if (p === "/shoppingBasket/remove") return (rows = rows.filter((r) => r.variant?.barCode !== u.searchParams.get("barcode"))), json(null);
    if (p === "/shoppingBasket/add") {
      const { categoryNumber, categoryName, variants } = JSON.parse(init.body);
      rows.push({ categoryId: Number(categoryNumber), categoryName, quantity: variants[0].quantity, variant: variants[0] });
      return json(null);
    }
    if (p === "/order/purchase") return new Response("", { status: 401 });
    throw new Error(`unexpected ${p}`);
  });
  const changes = () => calls.filter((p) => p.startsWith("/shoppingBasket/") && p !== "/shoppingBasket/getCart").length;

  assert.equal((await beyachad.addToCart("beyachad:2", 1, { only: true })).choose_one_of.length, 2);
  rows.push({ categoryId: 5, categoryName: "הופעה", quantity: 2, tickets: [{}] });
  await assert.rejects(beyachad.addToCart("beyachad:2:3", 1, { only: true }), /beyachad:5/);
  assert.equal(changes(), 0, "nothing removed before a choice, nor when seats are in the cart");
  rows.pop();

  const bought = await beyachad.addToCart("beyachad:2:3", 2, { only: true });
  assert.deepEqual(bought.removed_from_cart.map((l) => l.line_id), ["beyachad:1:9"]);
  assert.deepEqual(bought.cart.lines.map((l) => [l.line_id, l.qty, l.pay]), [["beyachad:2:3", 2, 60]]);
  assert.equal(bought.cart_had_other_items, false);

  const logins = () => calls.filter((p) => p === "/users/authenticate").length;
  const signedIn = logins();
  dropped = 2;
  assert.deepEqual((await Promise.all([beyachad.cart(), beyachad.cart()])).map((c) => c.total), [60, 60]);
  assert.equal(logins(), signedIn + 1, "two calls that hit the dropped session sign in once");

  const order = await beyachad.preparePayment();
  await assert.rejects(beyachad.pay(order, "12345"), (e) => e.kind === "expired");
  assert.equal(calls.filter((p) => p === "/order/purchase").length, 1);
  assert.equal(logins(), signedIn + 1);
});

test("ביחד בשבילך vouchers: a code redeemed hours after the order is used, a card load stays open, a hotel is a booking with its stay; orders group lines", async (t) => {
  tempData(t);
  const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(path.join(process.env.DATA_DIR, "beyachad.json"), JSON.stringify({ id: "000000018", key }));
  const row = (o) => ({ name: "x", variantName: "", quantity: 1, customerPrice: 10, orderDate: "2026-12-01T10:00:00", expiredDate: "2028-12-01T23:59:59", dateOfRedim: "2026-12-01T10:06:00", benefitStatusName: "Implemented", redimTypeId: 999, ...o });
  const variants = [
    row({ name: "פארק", dtsRedimCode: "5555666677778888", dateOfRedim: "2026-12-09T00:00:00" }),
    row({ name: "תן ביס - שובר בשווי 100 ₪", dtsRedimCode: "1234567890123", dateOfRedim: "2026-12-20T00:00:00", orderGuid: "g1" }),
    row({ name: "מלון", variantName: "זוג 31-1/1", dtsRedimCode: "5555666677778888", expiredDate: "2026-12-31T23:59:59", maxCancelDate: "2027-01-15T10:00:00", isCancelable: 1, dateOfRedim: "1900-01-01T00:00:00", benefitStatusName: "NotImplemented", redimTypeId: 111, customerPrice: 900 }),
    row({ name: "מופע", eventDate: "03-12-2026", dateOfRedim: "2026-12-03T19:00:00", endDate: "0001-01-01T00:00:00", expiredDate: "0001-01-01T00:00:00" }),
    row({ name: "rebar", dtsRedimCode: "9999", orderGuid: "g1" }),
  ];
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = new URL(url).pathname.replace(/^\/api/, "");
    const data = { "/users/authenticate": { firstName: "דנה" }, "/users/getCurrentUser": { cardNumber: "5555 6666 7777 8888" }, "/purchases/purchaseHistory": { variants } }[p];
    return new Response(JSON.stringify({ status: true, data }));
  });
  const [card, tenBis, hotel, show, drink] = await beyachad.vouchers();
  assert.deepEqual([card.type, card.code, card.status, card.redeemed_on], ["member_card_load", undefined, "issued", "2026-12-09"], "a card load stays open after its first use");
  assert.deepEqual([tenBis.code, tenBis.value, tenBis.status, tenBis.redeemed_on], ["1234567890123", 100, "used", "2026-12-20"]);
  assert.deepEqual([drink.status, drink.redeemed_on], ["issued", undefined], "a stamp minutes after the order is the code being issued");
  assert.deepEqual([hotel.type, hotel.code, hotel.status, hotel.check_in, hotel.check_out, hotel.cancel_by], ["booking", undefined, "pending", "2026-12-31", "2027-01-01", "2026-12-31"]);
  assert.deepEqual([show.event_date, show.valid_until, show.redeemed_on], ["2026-12-03", undefined, undefined]);
  const orders = await beyachad.orders("2026-11-01");
  assert.deepEqual(orders.map((o) => [o.order ?? null, o.quantity, o.paid]), [[null, 1, 10], ["g1", 2, 20], [null, 1, 900], [null, 1, 10]], "the two lines of one order are one row, priced together");
});

test("deals: a club's first listing is the baseline, a deal that appears later is new from that day and keeps it if it drops off and returns", async (t) => {
  tempData(t);
  let listing = [{ offer_id: "c:1", title: "a", pay: 50, gets: 100 }, { offer_id: "c:2", title: "b" }];
  const club = { id: "c", deals: async () => listing };
  assert.deepEqual((await dealsOf(club)).deals.map((d) => [d.offer_id, d.first_seen, d.saving_pct]), [["c:1", null, 50], ["c:2", null, null]]);
  listing = [{ offer_id: "c:1", title: "a" }, { offer_id: "c:3", title: "c" }];
  assert.equal((await dealsOf(club)).deals.length, 2, "read again within 6 hours: the kept listing");
  assert.deepEqual((await dealsOf(club, { fresh: true })).deals.map((d) => [d.offer_id, d.first_seen]), [["c:1", null], ["c:3", israelDate()]]);
  listing = [{ offer_id: "c:1", title: "a" }];
  assert.deepEqual((await dealsOf(club, { fresh: true })).deals.map((d) => [d.offer_id, d.first_seen]), [["c:1", null]], "a deal back after a partial listing is not new");
  listing = [];
  await assert.rejects(dealsOf(club, { fresh: true }), /no deals/);
});

test("my_vouchers: identical rows merge into one, past dates expire, a zero balance is used, and the filters pick open, soon-expiring or by brand", () => {
  const v = (o) => ({ source: "s", item: "תן ביס 100", quantity: 1, paid: 80, valid_until: "2027-01-10", status: "issued", ...o });
  const rows = [
    v({ club_status: "Implemented" }),
    v({ club_status: "Expired" }),
    v({ item: "מופע", valid_until: "2026-12-01" }),
    v({ item: "Wolt", code: "a", balance: 0 }),
    v({ item: "שובר", code: "b", valid_until: "2030-01-01" }),
    { source: "x", error: "down" },
  ];
  const today = "2026-12-19";
  const open = tidyVouchers(rows, {}, today);
  assert.deepEqual(open.map((r) => [r.item ?? r.error, r.quantity, r.paid]), [["תן ביס 100", 2, 160], ["שובר", 1, 80], ["down", undefined, undefined]]);
  assert.deepEqual(tidyVouchers(rows, { status: "all" }, today).map((r) => r.status ?? "error"), ["issued", "expired", "used", "issued", "error"]);
  assert.deepEqual(tidyVouchers(rows, { expiring_within_days: 30 }, today).map((r) => r.item ?? r.error), ["תן ביס 100", "down"]);
  assert.deepEqual(tidyVouchers(rows, { brand: "10bis" }, today).map((r) => r.item ?? r.error), ["תן ביס 100", "down"]);
  assert.deepEqual(tidyVouchers(rows, { status: "used" }, today).map((r) => r.item ?? r.error), ["Wolt", "down"]);
  const dated = [v({ item: "a", ordered: "2026-11-01" }), v({ item: "b", ordered: "2026-12-01", code: "c", balance_known: false }), v({ item: "show", valid_until: undefined, event_date: "2026-12-18" })];
  assert.deepEqual(tidyVouchers(dated, { status: "all", since: "2026-11-15", until: "2026-12-10" }, today).map((r) => r.item), ["b"]);
  assert.equal(tidyVouchers(dated, { status: "all" }, today)[2].status, "expired", "a show that took place is expired");
  assert.match(tidyVouchers(dated, {}, today)[1].balance_reason, /club/);
});

test("שלך/Pais pay: the order is made only on pay, a changed total or 3-D Secure is not charged, and a pick is paid once", async (t) => {
  const { yours } = await import("../src/sources/finiti.js");
  t.after(() => yours.logout());
  const page = {
    evaluate: async (fn, args) => (args ? { status: 200, text: JSON.stringify({ status_code: 0 }) } : "test-agent"),
    context: () => ({ cookies: async () => [{ domain: ".yours.co.il", name: "XSRF-TOKEN", value: "x" }, { domain: "google.com", name: "NID", value: "y" }] }),
  };
  await yours.login({ id: "18" }, async () => ({ page, device: "d", close: async () => {} }));

  const calls = [];
  let quote = 90;
  let payAnswer = { status_code: 200 };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const apiPath = new URL(url).pathname;
    const body = JSON.parse(init.body);
    calls.push([apiPath, body]);
    assert.equal(init.headers.Cookie, "XSRF-TOKEN=x");
    const answers = {
      "/member/info": { status_code: 0, member: { first_name: "דנה" } },
      "/product/1": { status_code: 0, product: { checkout_type_id: 1, prices: [
        { pricelist_price_id: 11, product_stock_id: 7, pricelist_name: "100 ₪", club_price: 45, market_price: 100 },
        { pricelist_price_id: 12, product_stock_id: 8, pricelist_name: "200 ₪", club_price: 90, market_price: 200 },
      ] } },
      "/member/fop/get": { status_code: 0, payment_methods: [{ id: 1, expire_year: 2020, expire_month: 1 }, { id: 2, expire_year: 2099, expire_month: 1, digits: "1234", card_hebrew_name: "ויזה" }, { id: 3, expire_year: 2099, expire_month: 1, digits: "5678" }] },
      "/member/eligibility/check": { status_code: 0, summary: { order_id: 555, total_value: quote } },
      "/member/fop/order/pay": payAnswer,
    };
    return new Response(JSON.stringify(answers[apiPath]));
  });

  assert.deepEqual(await yours.finishLogin({ code: "1234" }), { who: "דנה" });
  assert.equal((await yours.addToCart("yours:1", 1)).choose_one_of.length, 2);
  const pick = async () => {
    await yours.addToCart("yours:1:11", 2);
    return yours.preparePayment();
  };
  const made = () => calls.filter(([p]) => p === "/member/eligibility/check").length;
  const charged = () => calls.filter(([p]) => p === "/member/fop/order/pay");

  let order = await pick();
  assert.equal(order.total, 90);
  assert.deepEqual(order.cards, [{ id: "2", label: "ויזה · •••• 1234" }, { id: "3", label: "•••• 5678" }]);
  assert.equal(made(), 0, "picking makes no order");

  quote = 95;
  await assert.rejects(yours.pay(order, "123", "2"), /95/);
  assert.equal(charged().length, 0);

  quote = 90;
  order = await pick();
  await assert.rejects(yours.pay(order, "123", "1"), /כבר לא שמור/);
  await assert.rejects(yours.pay(order, "123", "2"), /3-D Secure/);
  order = await pick();
  payAnswer.status_code = 7;
  payAnswer.status_msg = "CVV שגוי";
  await assert.rejects(yours.pay(order, "999", "3"), /CVV שגוי/);
  order = await yours.preparePayment();
  payAnswer.status_code = 0;
  assert.match((await yours.pay(order, "321", "3")).note, /555/);
  assert.deepEqual(charged().map(([, b]) => [b.card_id, b.cvv, b.order_id]), [[2, "123", 555], [3, "999", 555], [3, "321", 555]]);
  assert.equal(calls.find(([p]) => p === "/member/eligibility/check")[1].only_check_eligibility, "N");
  await assert.rejects(yours.pay(order, "321", "3"), /השתנתה/);
  assert.equal(charged().length, 3);

  // A charge the site answers with an error, or in an unknown shape, may have gone through.
  for (const [status, body] of [[500, { message: "Server Error" }], [419, { message: "expired" }], [200, { message: "?" }]]) {
    order = await pick();
    t.mock.method(globalThis, "fetch", async (url) => {
      const apiPath = new URL(url).pathname;
      if (apiPath === "/member/fop/order/pay") return new Response(JSON.stringify(body), { status });
      const answers = {
        "/member/fop/get": { status_code: 0, payment_methods: [{ id: 3, expire_year: 2099, expire_month: 1 }] },
        "/member/eligibility/check": { status_code: 0, summary: { order_id: 556, total_value: quote } },
        "/product/1": { status_code: 0, product: { checkout_type_id: 1, prices: [{ pricelist_price_id: 11, product_stock_id: 7, pricelist_name: "100 ₪", club_price: 45, market_price: 100 }] } },
      };
      return new Response(JSON.stringify(answers[apiPath]));
    });
    await assert.rejects(yours.pay(order, "123", "3"), (e) => !e.refused && /no clear answer/.test(e.message), `HTTP ${status}`);
  }

  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 302, headers: { Location: "https://yours.co.il" } }));
  assert.equal((await yours.probe()).session, "expired", "signed out, the club redirects /member/ calls home");
  assert.equal(yours.status().signed_in, false);
});

test("שלך: past the monthly limit the quote uses the higher price; open orders list their codes", async (t) => {
  const { yours } = await import("../src/sources/finiti.js");
  t.after(() => yours.logout());
  const page = {
    evaluate: async (fn, args) => (args ? { status: 200, text: JSON.stringify({ status_code: 0 }) } : "test-agent"),
    context: () => ({ cookies: async () => [{ domain: ".yours.co.il", name: "XSRF-TOKEN", value: "x" }] }),
  };
  await yours.login({ id: "18" }, async () => ({ page, device: "d", close: async () => {} }));
  const month = israelDate().slice(0, 7);
  let balance = 2;
  let later = 190;
  const detailed = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const apiPath = new URL(url).pathname;
    if (apiPath.startsWith("/member/order/")) detailed.push(apiPath);
    const answers = {
      "/member/info": { status_code: 0, member: { first_name: "דנה" } },
      "/product/5": { status_code: 0, product: {
        checkout_type_id: 1, available_eligibilities_number: balance,
        eligibility_sale_limit_period_quantity: 2, eligibility_sale_limit_period_id: 4, eligibility_sale_limit_period_length: 1,
        prices: [{ pricelist_price_id: 9, pricelist_name: "200 ₪", club_price: 109, discounted_price: later, market_price: 200, eligibilities_use: 1 }],
      } },
      "/member/orders/1": { status_code: 0, orders: [
        { order_id: 1, product_id: 5, order_date: `${month}-04 10:00:00`, eligibilities_used: 1, marketing_status_id: 2, product_name: "200 ₪" },
        { order_id: 2, product_id: 5, order_date: "2020-01-01 10:00:00", eligibilities_used: 1, marketing_status_id: 1, product_name: "old" },
        { order_id: 3, product_id: 6, order_date: `${month}-05 10:00:00`, eligibilities_used: 1, marketing_status_id: 1, product_name: "תן ביס", total_quantity: 2, total_value: 160 },
        { order_id: 4, product_id: 7, order_date: `${month}-06 10:00:00`, eligibilities_used: 1, marketing_status_id: 3, product_name: "סטימצקי" },
      ] },
      "/member/fop/get": { status_code: 0, payment_methods: [{ id: 1, expire_year: 2099, expire_month: 1 }] },
      "/member/order/4": { status_code: 5 },
      "/member/order/3": { status_code: 0, codes: [{ code: "1111", cvv: "222", expire_date: "12/31", balance: 100 }, { code: "3333", cvv: "444", expire_date: "12/31", balance: 0 }] },
    };
    return new Response(JSON.stringify(answers[apiPath] ?? { status_code: 0, orders: [] }));
  });
  await yours.finishLogin({ code: "1234" });

  const two = await yours.addToCart("yours:5:9", 2);
  assert.equal(two.pay, 109 + 190, "this month's order on the product leaves one at the club price");
  assert.match(two.note, /1 × 109/);
  assert.equal((await yours.preparePayment()).total, 299);
  balance = 0;
  assert.equal((await yours.addToCart("yours:5:9", 1)).pay, 190, "no member balance left");
  later = null;
  await assert.rejects(yours.addToCart("yours:5:9", 1), /only 0 left/);

  const listed = await yours.vouchers();
  assert.deepEqual(detailed, ["/member/order/3", "/member/order/4"], "only orders with a balance left, from the last year, are opened");
  assert.deepEqual(listed.map((v) => [v.order, v.code ?? null, v.error ?? null]), [[1, null, null], [3, "1111", null], [3, "3333", null], [4, null, "שלך: request refused"]]);
  assert.deepEqual(listed.map((v) => [v.status, v.valid_until ?? null]), [["used", null], ["issued", "2031-12-31"], ["issued", "2031-12-31"], ["partly_used", null]], "a card-style month expires at its end");
  assert.deepEqual(listed.filter((v) => v.order === 3).map((v) => [v.quantity, v.paid]), [[1, 80], [1, 80]], "an order of two with a code each splits its price");
  assert.deepEqual((await yours.orders(`${month}-01`)).map((o) => [o.order, o.paid]), [[1, undefined], [3, 160], [4, undefined]], "orders: one row per order, codes not opened");
});

test("שלך/Pais with CLUBS_KEEP_SIGNED_IN: the session survives a restart and signing out deletes it", async (t) => {
  tempData(t);
  process.env.CLUBS_KEEP_SIGNED_IN = "1";
  t.after(() => delete process.env.CLUBS_KEEP_SIGNED_IN);
  const { club } = await import("../src/sources/finiti.js");
  const make = () => club({ id: "keep", name: "Keep", site: "https://keep.example", sendCode: async () => ({ answer: { status_code: 0 } }), checkCode: () => ["/member/otp-validate", {}] });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ status_code: 0, member_info: { first_name: "דנה" } })));
  const page = {
    evaluate: async (fn, args) => (args ? { status: 200, text: JSON.stringify({ status_code: 0 }) } : "test-agent"),
    context: () => ({ cookies: async () => [{ domain: ".keep.example", name: "keep_session", value: "s" }] }),
  };
  const first = make();
  await first.login({ id: "18" }, async () => ({ page, close: async () => {} }));
  assert.deepEqual(await first.finishLogin({ code: "1234" }), { who: "דנה" });
  const file = path.join(process.env.DATA_DIR, "keep-session.json");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const afterRestart = make();
  assert.equal(afterRestart.status().signed_in, true);
  assert.equal(afterRestart.status().who, "דנה");
  afterRestart.logout();
  assert.equal(fs.existsSync(file), false);
  assert.equal(make().status().signed_in, false);
});

test("dueRows: every club's due rows soonest first; a club that rejects or hangs gives an error row and stops no other", async () => {
  const club = (name, vouchers) => ({ id: name, name, vouchers });
  const row = (source, item, valid_until) => ({ source, item, valid_until, status: "issued", code: `c-${item}` });
  const sources = [
    club("a", async () => [row("a", "later", "2026-12-20"), row("a", "too far", "2027-06-01")]),
    club("b", async () => Promise.reject(new Error(""))),
    club("c", () => new Promise(() => {})),
    club("d", async () => [row("d", "sooner", "2026-12-03")]),
    { id: "no-vouchers", name: "e" },
  ];
  const rows = await dueRows(30, { sources, today: "2026-12-01", timeoutMs: 20 });
  assert.deepEqual(rows.map((r) => [r.source, r.item, r.code]), [["d", "sooner", "c-sooner"], ["a", "later", "c-later"], ["b", undefined, undefined], ["c", undefined, undefined]]);
  assert.ok(rows.slice(2).every((r) => r.error));
});

test("max_pay is held against the conditional price, marks an offer that fits only there, and the order ignores it", () => {
  const offers = [
    { offer_id: "leumi", pay: 485, bonus_pay: 379, gets: 500 },
    { offer_id: "hot", pay: null, bonus_pay: 52, gets: 99.8 },
    { offer_id: "none", pay: null },
    { offer_id: "plain", pay: 40, gets: 50 },
  ];
  const marks = (max) => rank(offers, max).map((o) => [o.offer_id, o.max_pay_needs_condition ?? false]);
  assert.deepEqual(marks(400), [["plain", false], ["leumi", true], ["hot", true], ["none", false]]);
  assert.deepEqual(marks(60), [["plain", false], ["hot", true], ["none", false]]);
  assert.deepEqual(marks(50), [["plain", false], ["none", false]]);
  const ids = (list) => rank(list).map((o) => o.offer_id);
  assert.deepEqual(ids(offers), ids(offers.map(({ bonus_pay, ...o }) => o)));
});

test("a percent-only discount ranks as a saving; ceilings, ranges, conditions and cashback don't", () => {
  const pct = (details, more) => saving({ title: "שובר", details, pay: null, ...more }).saving_pct;
  assert.deepEqual(rank([{ offer_id: "ten", pay: 90, gets: 100 }, { offer_id: "percent", title: "שובר", details: "19% הנחה", pay: null }]).map((o) => [o.offer_id, o.saving_pct, o.saving_percent_only]), [["percent", 19, true], ["ten", 10, undefined]]);
  assert.equal(pct("הנחה של 6.5% בקופה"), 6.5);
  assert.equal(pct("הנחה 15%"), 15);
  assert.equal(pct("20% הנחה באתר, 10% הנחה בחנות"), 10);
  for (const text of [
    "עד 19% הנחה", "הנחה של עד 19%", "הנחה עד 19%", "20%-50% הנחה", "20-50% הנחה", "הנחה 20% - 50%", "20% עד 50% הנחה",
    "20% הנחה לסטטוס PRO", "20% הנחה לבעלי כרטיס", "20% הנחה למחזיקי כרטיס", "20% הנחה לחברי מועדון",
    "50% הנחה על השני", "50% הנחה על המוצר השני", "10% החזר", "הנחה של 10% החזר", "0% הנחה", "100% הנחה", "19% כותנה",
  ]) assert.equal(pct(text), null, text);
  assert.deepEqual(saving({ title: "80% הנחה", pay: null }), { saving_pct: 80, saving_percent_only: true, saving_doubtful: true });
  assert.equal(saving({ pay: null }).saving_pct, null);
  assert.equal(pct("20% הנחה", { bonus_pay: 52 }), null);
  assert.equal(pct("20% הנחה", { bonus_condition: "לחברי הוטיותר" }), null);
  assert.equal(pct("20% הנחה", { pay: 30 }), null);
});

test("a stated minimum spend is min_spend; a card condition or a count is not", () => {
  const spend = (details) => terms({ title: "שובר", details }).min_spend;
  for (const [text, expected] of [
    ["בקנייה מעל 200 ₪", 200], ["בקניה מעל ₪150", 150], ["ברכישה מינימלית של 1,000 ₪", 1000], ["בהזמנה מעל ל-80 ש״ח", 80],
    ["מינימום קנייה 99 ₪", 99], ["מינימום להזמנה של 120", 120], ["מינימום לקניה: 70 ₪", 70],
    ["ברכישה ב-300 ₪ ומעלה", 300], ["בקנייה ₪250 ומעלה", 250],
    ["הוטיותר: רק למי שרוכש ב-2,500 ₪ ומעלה בכרטיס הוט", undefined], ["ברכישה מעל 2 כרטיסים", undefined], ["בקנייה מעל הסכום הנקוב", undefined],
  ]) assert.equal(spend(text), expected, text);
});

test("a Nofshonit search marks categories whose limits were not loaded, and says when it was cut", async (t) => {
  tempData(t);
  const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(path.join(process.env.DATA_DIR, "beyachad.json"), JSON.stringify({ id: "000000018", key }));
  let count = 20;
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams } = new URL(url);
    const p = pathname.replace(/^\/api/, "");
    const id = Number(searchParams.get("categoryId"));
    if (id === 2) return new Response("error", { status: 500 });
    const data = {
      "/users/authenticate": { firstName: "דנה" },
      "/search/GetSearchData": Array.from({ length: count }, (_, i) => ({ categoryId: i + 1, categoryName: "שובר", prices: [10] })),
      "/category/GetCategoryProducts": { categoryId: id, categoryName: "שובר", variants: [{ barCode: "a", name: "100 ₪", price: 72, monthlyLimit: 1 }] },
      "/purchases/purchaseHistory": { variants: [] },
    }[p];
    return new Response(JSON.stringify({ status: true, data }));
  });
  const offers = await beyachad.search("שובר");
  assert.equal(offers.cut, "first 20 results; there may be more");
  assert.deepEqual(offers.slice(0, 6).map((o) => o.limits_loaded), [undefined, false, undefined, undefined, undefined, false]);
  count = 6;
  assert.equal((await beyachad.search("שובר")).cut, undefined);
});

/** find over made-up sources: one per source name among the offers. */
const findIn = (offers, args = {}) =>
  find({ need: "סינמה", ...args }, [...Map.groupBy(offers, (o) => o.source)].map(([name, list]) => ({ name, search: async () => list })));
const made = (source, n, more) => ({ source, offer_id: `${source}:${n}`, url: `https://example.co.il/${source}/${n}`, title: `סינמה ${source} ${n}`, pay: null, gets: null, ...more });

test("find lists the conditional prices that beat the ordinary ones apart, also past the caps", async () => {
  const ordinary = ["a", "b", "c", "d"].flatMap((s) => Array.from({ length: 12 }, (_, i) => made(s, i, { pay: 120, gets: 200 })));
  const attraction = made("hot", "attraction", { bonus_pay: 99, bonus_condition: "tier" });
  const ticket = made("leumi", "ticket", { pay: 140, gets: 150, bonus_pay: 10, bonus_condition: "bonus" });
  const { offers, best_if_you_qualify: best } = await findIn([...ordinary, attraction, ticket]);
  assert.deepEqual(best.map((o) => o.offer_id), ["leumi:ticket", "hot:attraction"]);
  assert.ok(!offers.some((o) => o.offer_id === "hot:attraction"));
  assert.equal(best[1].bonus_condition, "tier");
});

test("best_if_you_qualify compares like with like, and leaves out what can't be had", async () => {
  const ids = async (offers, args) => (await findIn(offers, args)).best_if_you_qualify?.map((o) => o.offer_id);
  const ticket = made("leumi", "t", { pay: 50, gets: 50, bonus_pay: 30 });
  assert.equal(await ids([ticket, made("max", "cheaper", { pay: 30, gets: 50 })]), undefined, "equal to a covering price");
  assert.equal(await ids([ticket, made("max", "cheaper", { pay: 25, gets: 60 })]), undefined);
  assert.deepEqual(await ids([ticket, made("max", "popcorn", { pay: 15 })]), ["leumi:t"], "popcorn states no value, so it doesn't block a ticket");
  // No ordinary price covers the value: the shares of the value are compared.
  const tier = made("hot", "t", { bonus_pay: 30, gets: 50 });
  assert.deepEqual(await ids([tier, made("max", "small", { pay: 20, gets: 25 })]), ["hot:t"], "0.6 of the value against 0.8");
  assert.equal(await ids([tier, made("max", "small", { pay: 10, gets: 25 })]), undefined);
  assert.equal(await ids([made("hot", "novalue", { bonus_pay: 30 }), made("max", "cheaper", { pay: 20 })]), undefined);
  assert.equal(await ids([{ ...ticket, in_stock: false }, { ...ticket, offer_id: "leumi:q", quota: { remaining: 0 } }]), undefined);
  assert.equal(await ids([ticket], { max_pay: 20 }), undefined);
  assert.equal(await ids([made("max", "plain", { pay: 20 })]), undefined);
  const many = await findIn(Array.from({ length: 7 }, (_, i) => made("hot", i, { bonus_pay: 10 + i })));
  assert.equal(many.best_if_you_qualify.length, 5);
  assert.match(many.note, /2 more conditional offers not listed/);
});

test("find returns details-only matches instead of nothing", async () => {
  const fuel = made("max", "d", { title: "שובר", details: "תקף גם לדלק", pay: 90, gets: 100 });
  const titled = made("max", "t", { title: "שובר דלק", pay: 500 });
  for (const [offers, args] of [[[fuel], {}], [[fuel, titled], { max_pay: 100 }]]) {
    const result = await findIn(offers, { need: "דלק", ...args });
    assert.deepEqual(result.offers.map((o) => o.offer_id), ["max:d"]);
    assert.equal(result.note, "No offer names the query in its title; these name it only in their details.");
  }
  const brandOnly = await findIn([fuel, titled], { need: "דלק", min_match: "brand" });
  assert.deepEqual(brandOnly.offers, []);
});

test("the same voucher from several stores is one entry with all links, and buy knows each of them", async () => {
  const voucher = (source, n, more) => made(source, n, { title: 'שובר בסינמה סיטי', brand: "סינמה סיטי", pay: 80, gets: 100, ...more });
  const stores = ["isracard", "isracardtop", "amex", "powercard"];
  const [one, ...rest] = (await findIn(stores.map((s) => voucher(s, 1, s === "amex" ? { title: "שובר  בסינמה-סיטי" } : {})))).offers;
  assert.equal(rest.length, 0);
  assert.deepEqual(one.stores.map((s) => [s.source, s.offer_id, s.url]), stores.map((s) => [s, `${s}:1`, `https://example.co.il/${s}/1`]));

  const apart = async (more) => (await findIn([voucher("isracard", 1), voucher("amex", 1, more)])).offers.length;
  for (const more of [{ pay: 81 }, { gets: 110 }, { brand: "הוט סינמה" }, { details: "כולל סופ\"ש" }, { details: "בקנייה מעל 200 ₪" }, { quota: { remaining: 1 } }, { bonus_condition: "x" }]) {
    assert.equal(await apart(more), 2, JSON.stringify(more));
  }
  const unpriced = await findIn(["isracard", "amex"].map((s) => voucher(s, 1, { pay: null })));
  assert.equal(unpriced.offers.length, 2);
  const twice = await findIn([voucher("isracard", 1), voucher("isracard", 2)]);
  assert.deepEqual(twice.offers.map((o) => o.stores), [undefined, undefined]);

  await findIn([voucher("isracard", "first"), voucher("powercard", "second")]);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
  const bought = await client.callTool({ name: "buy", arguments: { offer_id: "powercard:second" } });
  assert.equal(JSON.parse(bought.content[0].text).pay_here, "https://example.co.il/powercard/second");
  await client.close();
});

test("find counts what its caps left out, names sources that hit their own limit, and only then", async () => {
  const list = (source, n, more) => Array.from({ length: n }, (_, i) => made(source, i, more));
  const one = await findIn(list("a", 15));
  assert.deepEqual(one.left_out, { total: 3, by_source: { a: 3 } });
  assert.match(one.note, /3 offers left out by the limits of 12 per source and 40 in total: a 3\./);
  const many = await findIn(["a", "b", "c", "d", "e"].flatMap((s) => list(s, 13)));
  assert.equal(many.offers.length, 40);
  assert.equal(many.left_out.total, 25);
  assert.equal(Object.values(many.left_out.by_source).reduce((sum, n) => sum + n), 25);
  const few = await findIn(list("a", 3));
  assert.deepEqual([few.left_out, few.source_limits, few.note], [undefined, undefined, undefined]);

  const cut = { name: "max", search: async () => Object.assign([], { cut: "first 50 results; there may be more" }) };
  const failed = { name: "bad", search: async () => Promise.reject(new Error("HTTP 500")) };
  const result = await find({ need: "סינמה" }, [cut, failed]);
  assert.deepEqual(result.source_limits, [{ source: "max", limit: "first 50 results; there may be more" }]);
  assert.equal(result.note, "max reached its own limit (first 50 results; there may be more).");
  assert.deepEqual(result.skipped.map((s) => s.source), ["bad"]);

  const marked = await findIn([made("a", 1, { pay: 200, bonus_pay: 50 })], { max_pay: 100 });
  assert.match(marked.note, /1 offers are within max_pay only at their conditional price \(max_pay_needs_condition\)\./);
});

test("an offer for the shop's own chain or branches is a brand match; a mere mention is not", () => {
  for (const title of ["שובר לרשת גולף", "שובר ברשת גולף", "שמיכה ברשת חנויות גולף", "שובר לרשת חנויות גולף", "שובר בסניפי גולף", "שובר ולרשת גולף"]) {
    assert.equal(relevance({ title }, "גולף"), 3, title);
  }
  assert.equal(relevance({ title: "10% הנחה בשובר לרשת רמי לוי" }, "רמי לוי"), 3);
  for (const title of ["כיסא אוכל וולט", "מברשת וולט", "חנות ליד וולט", "חנויות וולט"]) assert.equal(relevance({ title }, "וולט"), 2, title);
});

// Ranked for one shop, by offer_id: what each offer ends up with.
const ranking = (query, offers) => Object.fromEntries(rank(offers.map((o, i) => ({ offer_id: String(i), ...o })), undefined, query).map((o) => [o.offer_id, o]));
const borrowed = (query, donor, taker) => ranking(query, [{ pay: 80, gets: 100, ...donor }, { pay: 50, ...taker }])["1"];
const nothingBorrowed = (o, message) => assert.deepEqual([o.gets, o.gets_estimated, o.saving_pct], [undefined, undefined, null], message);

test("a face value is borrowed only from the same model and brand", () => {
  const vacuum = (model) => ({ title: `דייסון שואב אבק אלחוטי ${model}` });
  nothingBorrowed(borrowed("דייסון", vacuum("V15 Detect"), vacuum("V8 Origin")));
  const same = { title: "דייסון שואב אבק אלחוטי" };
  nothingBorrowed(borrowed("דייסון", { ...same, details: "דגם BHHV520B" }, { ...same, details: "דגם BHHV315B" }), "the model is only in the details");
  nothingBorrowed(borrowed("דייסון", { ...same, details: "דגם BHHV315B" }, same));
  for (const [a, b] of [["דגם V15", "דגם V8"], ["SV-25", "SV-12"], ["SV 25", "SV 12"], ["V15", "V8"], ["דגם 500", "דגם 600"]]) {
    nothingBorrowed(borrowed("דייסון", { ...same, details: a }, { ...same, details: b }), `${a} / ${b}`);
  }
  assert.equal(borrowed("דייסון", { ...same, details: "דגם SV-25" }, { ...same, details: "דגם SV25" }).gets, 100);
  nothingBorrowed(borrowed("דייסון", { ...same, brand: "דייסון" }, { ...same, brand: "Dyson Pro" }));
  assert.equal(borrowed("דייסון", same, { title: "דייסון שואב אבק אלחוטי ברשת חנויות" }).gets, 100);
});

test("a cinema ticket borrows only from its own ticket type", () => {
  const ticket = (rest) => ({ title: `סינמה סיטי - ${rest}` });
  const single = ticket("כרטיס יחיד לסרט");
  for (const title of ["כרטיס ליחיד- מימוש בקופה", "כרטיס יחיד לסרט למימוש בימי חמישי בלבד", "כרטיס ליחיד- בחירת כיסא/שורה"]) {
    assert.equal(borrowed("סינמה סיטי", single, ticket(title)).gets, 100, title);
  }
  assert.equal(borrowed("סינמה סיטי", ticket("כרטיס זוגי לסרט"), ticket("כרטיס זוגי לסרט לכל השבוע")).gets, 100);
  for (const title of ["כרטיס זוגי לסרט", "כרטיס VIP", "פופקורן", "כרטיס יחיד + פופקורן"]) nothingBorrowed(borrowed("סינמה סיטי", single, ticket(title)), title);
});

test("nothing is borrowed without a core title, a donor value or a value above the price", () => {
  nothingBorrowed(borrowed("גולף", { title: "גולף" }, { title: "גולף" }), "empty core title");
  assert.doesNotThrow(() => ranking("גולף", [{ brand: "גולף", pay: 80, gets: 100 }, { brand: "גולף", pay: 50 }]), "no title or details");
  assert.equal(ranking("גולף", [{ title: "גולף חולצה", pay: 80 }, { title: "גולף חולצה", pay: 50 }])["1"].gets, undefined);
  nothingBorrowed(borrowed("גולף", { title: "גולף חולצה", gets: 50 }, { title: "גולף חולצה" }));
});

test("the same item for less, named by the shop's chain, comes first", () => {
  const dear = { title: "גולף שמיכה 12345", pay: 75 };
  const cheap = { title: "שמיכה 12345 ברשת חנויות גולף", pay: 49 };
  for (const gets of [undefined, 100]) {
    const order = rank([{ offer_id: "75", ...dear, gets }, { offer_id: "49", ...cheap }], undefined, "גולף");
    assert.deepEqual(order.map((o) => o.offer_id), ["49", "75"]);
  }
});

test("bedding and \"single/double\" state no number of people; couple offers still do", () => {
  const units = (title, details) => terms({ title, details, pay: 100 });
  for (const title of ["מגבת יחיד/זוגי", "מגבת זוגי\\יחיד", "מגבת ליחיד | לזוג", "מגבת יחיד או זוגי", "סט מצעים זוגי", "והמצעים זוגי", "כיסוי מיטה זוגי", "שמיכת פוך זוגית", "פוך זוגי", "שמיכה 1+1", "4 כרטיסים לכריות", "סט למיטה זוגית", "סט מיטה זוגי", "מגן מיטה זוגי", "כיסוי למיטה זוגית", "כירבולית זוגית", "מגבת יחיד-זוגי", "מגבת יחיד – זוגי", "מגבת יחיד ו/או זוגי"]) {
    assert.deepEqual(units(title), {}, title);
  }
  assert.deepEqual(units("סט סאטן", "למיטה זוגית"), {});
  for (const [title, details] of [["ארוחה זוגית"], ["כרטיס זוגי לסרט"], ["ארוחת בוקר זוגית עם קפה הפוך"], ["1+1 על קינוח"], ["לילה זוגי במלון", "כולל כרית לבחירה"]]) {
    assert.deepEqual(units(title, details), { units: 2, pay_per_person: 50 }, title);
  }
});

test("a double bedding set's value is not borrowed by a single one", () => {
  nothingBorrowed(borrowed("גולף", { title: "גולף סט מצעים זוגי" }, { title: "גולף סט מצעים יחיד" }));
});

test("one typo in a known shop name is corrected", () => {
  for (const [typed, used] of [
    ["מקדונלס", "מקדונלדס"],
    ["שופרסך", "שופרסל"],
    ["שופרסלל", "שופרסל"],
    ["שופסרל", "שופרסל"],
    ["שובר מקדונלס", "שובר מקדונלדס"],
    ["רמי לי", "רמי לוי"],
    ["סטימצקי׳ 100", null],
    ["סטימצק", "סטימצקי"],
  ]) assert.equal(correctName(typed), used, typed);
  for (const typed of ["מקדונלדס", "מקדונלד'ס", "בשופרסל", "וולט", "בולט", "זארא", "castor", "victor", "astro", "גוד פארק", "בגוד פארק", "ויקטוריה סיקרט", "מקדונס", "ארוחה", "", "?!"]) {
    assert.equal(correctName(typed), null, typed);
  }
});

test("find searches the corrected name and says so", async () => {
  const asked = [];
  const source = {
    name: "fake",
    search: async (need) => {
      asked.push(need);
      return [
        { offer_id: "other", title: "ארוחה במקום אחר", details: "כמו מקדונלדס", pay: 10, gets: 100 },
        { offer_id: "mc", title: "שובר לרשת מקדונלדס", pay: 80, gets: 100 },
      ];
    },
  };
  const broken = { name: "broken", search: async () => { throw new Error("down"); } };
  const result = await find({ need: "מקדונלס" }, [source, broken]);
  assert.deepEqual(asked, ["מקדונלס", "מקדונלדס"]);
  assert.deepEqual([result.need, result.used_name, result.offers[0].offer_id], ["מקדונלס", "מקדונלדס", "mc"]);
  assert.match(result.note, /^Searched for "מקדונלדס" instead of "מקדונלס"; tell the user\. 1 weaker matches left out/);
  assert.deepEqual(result.skipped, [{ source: "broken", reason: "down" }]);
  const exact = await find({ need: "מקדונלדס" }, [source]);
  assert.ok(!("used_name" in exact) && !/Searched for/.test(exact.note));
});

// A source that answers with the same offers whatever it is asked, and records what that was.
const recording = (...offers) => {
  const asked = [];
  return { name: "fake", asked, search: async (need) => (asked.push(need), offers) };
};

test("a word that finds something is searched as typed, never replaced", async () => {
  for (const [need, other] of [["gastro", "castro"], ["גסטרו", "קסטרו"], ["קסטרא", "קסטרו"]]) {
    const shops = [{ offer_id: "typed", title: `שובר ${need}`, pay: 90 }, { offer_id: "other", title: `שובר לרשת ${other}`, pay: 50, gets: 100 }];
    const found = recording(...shops);
    const typed = await find({ need }, [found]);
    assert.deepEqual([found.asked, typed.used_name, typed.offers.map((o) => o.offer_id)], [[need], undefined, ["typed"]], need);

    const without = recording(shops[1]);
    const offered = await find({ need }, [without]);
    assert.deepEqual([without.asked, offered.need, offered.used_name], [[need, other], need, other]);
    assert.ok(offered.note.startsWith(`Searched for "${other}" instead of "${need}"`));
  }
});

test("the corrected round keeps failed sources out and reports nothing when it finds nothing", async () => {
  const empty = recording();
  let calls = 0;
  const broken = { name: "broken", search: async () => { calls++; throw new Error("down"); } };
  const result = await find({ need: "מקדונלס" }, [empty, broken]);
  assert.deepEqual([empty.asked.length, calls, result.used_name, result.note], [2, 1, undefined, undefined]);
  assert.deepEqual(result.skipped, [{ source: "broken", reason: "down" }]);
});

test("a source failing only in the corrected round is skipped, or the name is offered", async () => {
  const flaky = (name) => ({ name, search: async (need) => { if (need === "מקדונלדס") throw new Error("down"); return []; } });
  const offered = await find({ need: "מקדונלס" }, [flaky("a")]);
  assert.equal(offered.used_name, undefined);
  assert.match(offered.note, /may be a typo of "מקדונלדס"/);
  const used = await find({ need: "מקדונלס" }, [flaky("a"), recording({ offer_id: "mc", title: "מקדונלדס", pay: 10 })]);
  assert.deepEqual([used.used_name, used.skipped], ["מקדונלדס", [{ source: "a", reason: "down" }]]);
});

test("no second round once the call's time is used up", async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const source = recording();
  const search = source.search;
  source.search = (need) => ((now += 45_000), search(need));
  const result = await find({ need: "מקדונלס" }, [source]);
  assert.deepEqual(source.asked, ["מקדונלס"]);
  assert.match(result.note, /may be a typo of "מקדונלדס"/);
});

test("a text with any condition word states no percent for everyone", () => {
  for (const text of [
    "50% הנחה על פריט שני", "הנחה של 50% על פריט שני", "50% הנחה על כרטיס שני", "50% הנחה על השנייה", "50% הנחה לפריט השני",
    "בין 20% ל-50% הנחה", "עד-50% הנחה", "עד כ-50% הנחה",
    "20% הנחה נוספת לסטטוס PRO", "20% הנחה לחברים בלבד",
    "לחברי מועדון: 20% הנחה", "20% הנחה בקנייה מעל 200 ₪", "20% הנחה. ההטבה לבעלי כרטיס",
  ]) assert.equal(saving({ title: "שובר", details: text, pay: null }).saving_pct, null, text);
  for (const text of ["19% הנחה. בתוקף עד 31.12.2026", "19% הנחה עד ה-30/6"]) assert.equal(saving({ title: text, pay: null }).saving_pct, 19, text);
});

test("a minimum spend that ends a sentence is read", () => {
  assert.equal(terms({ title: "שובר", details: "בקנייה מעל 200." }).min_spend, 200);
  assert.equal(terms({ title: "שובר", details: "מינימום קנייה 99." }).min_spend, 99);
});

test("a doubtful face value doesn't put a conditional price first", async () => {
  const inflated = made("leumi", "inflated", { pay: 299, bonus_pay: 250, gets: 6900 });
  const real = made("leumi", "real", { pay: 45, bonus_pay: 30, gets: 50 });
  const { offers, best_if_you_qualify: best } = await findIn([inflated, real]);
  assert.equal(offers.find((o) => o.offer_id === "leumi:inflated").saving_doubtful, true);
  assert.deepEqual(best.map((o) => o.offer_id), ["leumi:real"]);
});

test("all the typed words in one title, in any order, are found as typed", async () => {
  for (const [need, typed, other] of [["שובר גסטרו", "גסטרו בר - שובר", "שובר קסטרו"], ["gastro voucher", "voucher for gastro bar", "castro voucher"]]) {
    const source = recording({ offer_id: "typed", title: typed, pay: 90 }, { offer_id: "other", title: other, pay: 50 });
    const result = await find({ need }, [source]);
    assert.deepEqual([source.asked, result.used_name, result.offers.map((o) => o.offer_id)], [[need], undefined, ["typed"]], need);
    assert.equal(result.note, "No offer has the query as written in its title; these have all its words.");
  }
});

test("source_limits come from the corrected round, and its note stands with the others", async () => {
  const source = {
    name: "max",
    search: async (need) => Object.assign(need === "מקדונלדס" ? [{ offer_id: "mc", title: "מקדונלדס", pay: 10 }] : [], { cut: `cut of ${need}` }),
  };
  const result = await find({ need: "מקדונלס" }, [source]);
  assert.deepEqual(result.source_limits, [{ source: "max", limit: "cut of מקדונלדס" }]);
  assert.match(result.note, /^Searched for "מקדונלדס" instead of "מקדונלס"; tell the user\. max reached its own limit/);
});

test("one vacuum cleaner from four card stores is one entry with four stores", async () => {
  const stores = ["isracard", "isracardtop", "amex", "powercard"];
  const titles = ["שואב אבק דייסון V15", "שואב אבק אלחוטי דייסון V15", "שואב אבק דייסון V15", "שואב אבק אלחוטי דייסון V-15"];
  const vacuums = stores.map((s, i) => made(s, 1, { title: titles[i], brand: "Dyson", pay: 680, gets: 1799 }));
  const { offers } = await findIn(vacuums, { need: "דייסון" });
  assert.equal(offers.length, 1);
  assert.deepEqual(offers[0].stores.map((s) => s.source), stores);
  // A bare product number does the same; another model or an accessory of it stays apart.
  const numbered = (title) => made("amex", 2, { title, brand: "Dyson", pay: 680, gets: 1799 });
  const count = async (a, b) => (await findIn([made("isracard", 1, { title: a, brand: "Dyson", pay: 680, gets: 1799 }), numbered(b)], { need: "דייסון" })).offers.length;
  assert.equal(await count("שואב אבק דייסון 44821", "שואב אבק אלחוטי דייסון 44821"), 1);
  assert.equal(await count("שואב אבק דייסון V15", "שואב אבק דייסון V8"), 2);
  assert.equal(await count("מברשת לדייסון V15", "סוללה לדייסון V15"), 2);
  assert.equal(await count("שובר דייסון למסעדות", "שובר דייסון למלונות"), 2);
});

test("one product number at different prices stays separate, cheapest first", async () => {
  const at = (source, pay, gets) => made(source, 1, { title: "דייסון מייבש שיער HD15", pay, gets });
  // The dearest states the highest list price, so by saving alone it would be first.
  const { offers } = await findIn([at("a", 165, 400), at("b", 159, 250), at("c", 155, 200)], { need: "דייסון" });
  assert.deepEqual(offers.map((o) => [o.pay, o.stores]), [[155, undefined], [159, undefined], [165, undefined]]);
});

test("a fast food chain's Leumi bonus prices are listed apart, five at most, each with its condition", async () => {
  const leumiOffer = (id, title, pay, bonus, market) =>
    toLeumi([{ product_id: id, name: title, provider_name: "מקדונלדס", discounted_price: pay, club_price: bonus, market_price: market }])[0];
  const found = [
    leumiOffer(1, "שובר מקדונלדס בשווי 50 ₪", 40, 15, 50),
    leumiOffer(2, "ארוחה במקדונלדס", 29, 7, 36),
    ...Array.from({ length: 6 }, (_, i) => leumiOffer(3 + i, `קינוח ${i} במקדונלדס`, 20, 12 + i / 10, 25)),
  ];
  const others = Array.from({ length: 12 }, (_, i) => made("max", i, { title: `מקדונלדס ${i}`, pay: 45, gets: 50 }));
  const result = await find({ need: "מקדונלדס" }, [{ name: "לאומי בונוס", search: async () => found }, { name: "max", search: async () => others }]);
  const best = result.best_if_you_qualify;
  assert.equal(best.length, 5);
  assert.ok(["leumi:1", "leumi:2"].every((id) => best.some((o) => o.offer_id === id)));
  assert.ok(best.every((o) => o.bonus_condition === "במסגרת הבונוס החודשי של כרטיס לאומי"));
});

test("vouchers of different values are not reordered by price for a word like 10bis, 3D or 4K", async () => {
  for (const [title, need] of [["שובר 10bis", "10bis"], ["כרטיס קולנוע דוגמה 3D", "קולנוע"], ["טלוויזיה Nova 4K", "Nova"]]) {
    const { offers } = await findIn([made("a", 1, { title, pay: 47, gets: 50 }), made("b", 1, { title, pay: 150, gets: 200 })], { need });
    assert.deepEqual(offers.map((o) => [o.pay, o.stores]), [[150, undefined], [47, undefined]], title);
  }
});

test("a vacuum cleaner with a model number at different list prices is cheapest first", async () => {
  const title = "שואב אבק דייסון V15";
  const { offers } = await findIn([made("a", 1, { title, pay: 680, gets: 1799 }), made("b", 1, { title, pay: 650, gets: 900 })], { need: "דייסון" });
  assert.deepEqual(offers.map((o) => o.pay), [650, 680]);
});

test("a decimal ceiling, payers, buyers and a numbered item are not a percent for everyone", () => {
  for (const details of ["עד 12.5% הנחה", "עד 2.5% הנחה בקופה", "20% הנחה למשלמים בכרטיס", "20% הנחה לרוכשי כרטיס", "50% הנחה על הפריט ה-2"]) {
    assert.equal(saving({ title: "שובר חנות דוגמה", details, pay: null }).saving_pct, null, details);
  }
});
