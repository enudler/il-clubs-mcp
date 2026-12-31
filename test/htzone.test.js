import test from "node:test";
import assert from "node:assert/strict";
import { name, search } from "../src/sources/htzone.js";

// The sample follows the shape htzone.js reads; it was not captured from the site. URLs and numeric prices are invented.
const sample = [
  { id: 96966, title: "Wolt PRO² shop", brand: "וולט", subtitle: "וולט · שובר בשווי 100 ₪", price: null, url: "https://www.htzone.co.il/product/96966" },
  { id: 118432, title: "סינמטק תל אביב", brand: "סינמטק", subtitle: "כרטיס לסרט במקום 49 ₪", price: 35, url: "https://www.htzone.co.il/product/118432" },
  { title: "שובר GiftZone בשווי 1,000 ₪", brand: "גיפטזון", price: 850, url: "https://www.htzone.co.il/product/118481" },
];
const [member, priced] = sample;
const MEMBERS_ONLY = "מחיר לחברים מחוברים בלבד";

const rpc = (result) => JSON.stringify({ jsonrpc: "2.0", id: 1, result });
const sse = (data) => `event: message\ndata: ${data}\n\n`;
const content = (text) => ({ content: [{ type: "text", text }] });
const answer = (payload) => sse(rpc(content(JSON.stringify(payload))));

/** Stubs fetch with one body (or Response) per call, in order; a call beyond them fails. Returns the requests made. */
function serve(t, ...bodies) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, ...options, body: JSON.parse(options.body) });
    assert.ok(calls.length <= bodies.length, `unexpected request number ${calls.length}`);
    const body = bodies[calls.length - 1];
    return body instanceof Response ? body : new Response(body);
  });
  return calls;
}

test("Hitechzone: products become offers", async (t) => {
  const calls = serve(t, answer({ products: sample, total_pages: 1 }));
  assert.deepEqual(await search("וולט"), [
    { offer_id: "htzone:96966", source: name, title: "Wolt PRO² shop", brand: "וולט", details: "וולט · שובר בשווי 100 ₪", pay: null, gets: 100, price_text: MEMBERS_ONLY, url: "https://www.htzone.co.il/product/96966" },
    { offer_id: "htzone:118432", source: name, title: "סינמטק תל אביב", brand: "סינמטק", details: "כרטיס לסרט במקום 49 ₪", pay: 35, gets: 49, price_text: undefined, url: "https://www.htzone.co.il/product/118432" },
    { offer_id: "htzone:https://www.htzone.co.il/product/118481", source: name, title: "שובר GiftZone בשווי 1,000 ₪", brand: "גיפטזון", details: "", pay: 850, gets: 1000, price_text: undefined, url: "https://www.htzone.co.il/product/118481" },
  ]);
  assert.equal(calls.length, 1);
  const [{ url, method, body, signal }] = calls;
  assert.equal(url, "https://www.htzone.co.il/mcp");
  assert.equal(method, "POST");
  assert.deepEqual(body, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_products", arguments: { query: "וולט", page: 1 } } });
  assert.ok(signal instanceof AbortSignal);
});

test("Hitechzone: a plain JSON answer is read like an SSE one", async (t) => {
  serve(t, rpc(content(JSON.stringify({ products: [priced] }))));
  assert.deepEqual((await search("סינמטק")).map((o) => o.offer_id), ["htzone:118432"]);
});

test("Hitechzone: pages are joined in order", async (t) => {
  const calls = serve(t, answer({ products: [member], total_pages: 2 }), answer({ products: [priced], total_pages: 2 }));
  assert.deepEqual((await search("וולט")).map((o) => o.offer_id), ["htzone:96966", "htzone:118432"]);
  assert.deepEqual(calls.map((c) => c.body.params.arguments.page), [1, 2]);
});

test("Hitechzone: at most three pages are read", async (t) => {
  const page = () => answer({ products: [member], total_pages: 10 });
  const calls = serve(t, page(), page(), page());
  assert.equal((await search("וולט")).length, 3);
  assert.equal(calls.length, 3);
});

test("Hitechzone: no results", async (t) => {
  for (const payload of [{ products: [], total_pages: 0 }, { products: [] }]) {
    const calls = serve(t, answer(payload));
    assert.deepEqual(await search("אין כזה"), []);
    assert.equal(calls.length, 1);
  }
});

test("Hitechzone: a member-only price stays unknown, with its text", async (t) => {
  const { price, ...absent } = member;
  serve(t, answer({ products: [member, absent, { ...member, price: 0 }] }));
  const offers = await search("וולט");
  assert.deepEqual(offers.map((o) => [o.pay, o.price_text, o.gets]), [[null, MEMBERS_ONLY, 100], [null, MEMBERS_ONLY, 100], [0, undefined, 100]]);
});

test("Hitechzone: an HTTP error is reported with its status", async (t) => {
  serve(t, new Response("unavailable", { status: 503 }));
  await assert.rejects(search("וולט"), /HTTP 503/);
});

// Answers that are not what htzone.js reads.
const broken = {
  "an HTML page": "<!doctype html><html><body>Request Rejected</body></html>",
  "a JSON-RPC error": sse(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Unknown tool" } })),
  "empty content": sse(rpc({ content: [] })),
  "a tool error in plain text": sse(rpc({ isError: true, ...content("Something went wrong") })),
  "text that is not JSON": sse(rpc(content("<products>"))),
};

test("Hitechzone: a changed or unexpected answer is rejected", async (t) => {
  for (const [what, body] of Object.entries(broken)) {
    serve(t, body);
    await assert.rejects(search("וולט"), what);
  }
});

test("Hitechzone: a failing later page rejects the whole search", async (t) => {
  serve(t, answer({ products: [member], total_pages: 2 }), new Response("error", { status: 500 }));
  await assert.rejects(search("וולט"), /HTTP 500/);
});

test("Hitechzone: a timeout is passed on", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  });
  await assert.rejects(search("וולט"), { name: "TimeoutError" });
});

test("Hitechzone: Hebrew text arrives and returns unchanged", async (t) => {
  const query = 'שובר לסופ"ש בת"א';
  const product = { id: 1, title: 'שובר לסופ"ש', brand: "צ'ק אין", subtitle: 'מלון בת"א · כולל חג', price: 300, url: "https://www.htzone.co.il/product/1" };
  const calls = serve(t, answer({ products: [product] }));
  const [offer] = await search(query);
  assert.equal(calls[0].body.params.arguments.query, query);
  assert.deepEqual([offer.source, offer.title, offer.brand, offer.details], ["הייטקזון", product.title, product.brand, product.subtitle]);
});

// Known bugs. `todo` tests run and are reported, but don't fail the run: whoever fixes one removes its flag.
const unexpected = async (t, body) => {
  serve(t, body);
  await assert.rejects(search("וולט"), /unexpected answer/i);
};

test("Hitechzone: an answer without products is an error", (t) =>
  unexpected(t, answer({ items: [member] })));

test("Hitechzone: a tool error with JSON text is an error", (t) =>
  unexpected(t, sse(rpc({ isError: true, ...content(JSON.stringify({ error: "rate limited" })) }))));

test("Hitechzone: a price sent as text is an error", { todo: "a string price is dropped without a price_text" }, (t) =>
  unexpected(t, answer({ products: [{ ...priced, price: "99 ₪" }] })));

test("Hitechzone: an unreadable answer says it is unexpected", async (t) => {
  for (const body of Object.values(broken)) await unexpected(t, body);
});

test("Hitechzone: a status discount is a conditional price, estimated from the value only when no price is shown", async (t) => {
  const subtitle = "כולל כפל מבצעים | 20% הנחה לסטטוס PRO²";
  const product = { id: 1, title: "שובר בשווי 100 ₪", price: null, subtitle };
  serve(t, answer({ products: [product, { ...product, price: 90 }, { ...product, title: "שובר" }, { ...product, subtitle: "עד 20% הנחה לסטטוס PRO" }] }));
  const condition = "לבעלי סטטוס PRO² בהייטקזון (20% הנחה)";
  assert.deepEqual((await search("שובר")).map((o) => [o.bonus_condition, o.bonus_pay, o.bonus_pay_estimated]), [
    [`${condition}; המחיר חושב מהשווי`, 80, true],
    [condition, undefined, undefined],
    [condition, undefined, undefined],
    [undefined, undefined, undefined],
  ]);
});

test("Hitechzone: says when more than three pages were there", async (t) => {
  for (const [total_pages, cut] of [[4, "first 3 pages"], [3, undefined]]) {
    const page = () => answer({ products: [member], total_pages });
    serve(t, page(), page(), page());
    assert.equal((await search("וולט")).cut, cut);
  }
});

test("Hitechzone: a dash in the subtitle is not a range", async (t) => {
  const product = { id: 1, title: "שובר בשווי 100 ₪", price: null };
  const subtitles = ["שובר - 20% הנחה לסטטוס PRO", "10%-20% הנחה לסטטוס PRO", "עד-20% הנחה לסטטוס PRO", "עד כ-20% הנחה לסטטוס PRO", "בין 10% ל-20% הנחה לסטטוס PRO"];
  serve(t, answer({ products: subtitles.map((subtitle) => ({ ...product, subtitle })) }));
  assert.deepEqual((await search("שובר")).map((o) => o.bonus_pay), [80, undefined, undefined, undefined, undefined]);
});
