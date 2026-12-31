import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import * as own from "../src/own.js";

process.env.CLUBS_ALLOW_PAY = "1";
process.env.CLUBS_PAY_URL = "https://pay.example.com";
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-web-"));
const { createWebHandler, createPayLink, payOutcome, vouchersUrl } = await import("../src/web.js");
const { readCart } = await import("../src/sources/nofshonit.js");

const paid = [];
let failWith = null;
let payGate = null;
const logins = [];
let loginRefusal = null;
let signedIn = false;
const fake = {
  id: "fake",
  name: "Fake club",
  loginFields: [{ name: "id", label: "ID", type: "text", pattern: "\\d{5,9}" }, { name: "password", label: "Password", type: "password" }],
  status: () => ({ ready: signedIn }),
  async login(details) {
    logins.push(details);
    if (loginRefusal) throw loginRefusal;
    signedIn = true;
    return { who: "Dana" };
  },
  logout: () => (signedIn = false),
  async pay(order, code, card) {
    await payGate;
    if (failWith) throw failWith;
    paid.push(card ? [order.total, code, card] : [order.total, code]);
    return { note: "ok" };
  },
};
const server = http.createServer(createWebHandler([fake]));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => {
  server.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});

const order = (total) => ({ source: "fake", title: "Fake club", lines: [{ item: "שובר <b>", qty: 1, pay: total }], total, code: { label: "code", pattern: "\\d{5}" } });
const linkPath = (total) => new URL(createPayLink(order(total))).pathname;
const post = (path, code, headers = {}) =>
  fetch(base + path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers }, body: `code=${code}` });

test("the link shows the order escaped, pays once with the typed code, and then answers with the payment", async () => {
  const path = linkPath(85);
  const shown = await (await fetch(base + path)).text();
  assert.match(shown, /85 ₪/);
  assert.match(shown, /שובר &#60;b&#62;/);

  assert.equal((await post(path, "12345", { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post(path, "12ab")).status, 400);
  assert.equal(paid.length, 0);

  const id = path.split("/").at(-1);
  assert.equal(payOutcome(id).status, "waiting");
  assert.equal((await post(path, "12345", { Origin: "https://pay.example.com" })).status, 200);
  assert.deepEqual(paid, [[85, "12345"]]);
  assert.equal(payOutcome(id).status, "paid");
  const again = await post(path, "12345");
  assert.equal(again.status, 200);
  assert.match(await again.text(), /שולם ✓/);
  assert.equal((await fetch(base + path)).status, 200);
  assert.equal(paid.length, 1);
});

test("a second press while the first is still paying pays once and waits to show it paid", async () => {
  const path = linkPath(5);
  const id = path.split("/").at(-1);
  const before = paid.length;
  let open;
  payGate = new Promise((r) => (open = r));
  const first = post(path, "11111");
  while (payOutcome(id).status !== "paying") await new Promise((r) => setTimeout(r, 5));
  const second = post(path, "11111");
  await new Promise((r) => setTimeout(r, 50));
  open();
  payGate = null;
  const pages = await Promise.all([first, second]);
  assert.deepEqual(pages.map((r) => r.status), [200, 200]);
  for (const r of pages) assert.match(await r.text(), /שולם ✓/);
  assert.equal(paid.length, before + 1);
});

test("an order over the cap is not paid, and the link is used up", async () => {
  const path = linkPath(1000);
  const before = paid.length;
  assert.equal((await post(path, "12345")).status, 403);
  assert.equal((await post(path, "12345")).status, 403);
  assert.equal(paid.length, before);
});

test("a club refusal says nothing was paid; any other failure says to check before retrying", async () => {
  failWith = Object.assign(new Error("wrong code"), { refused: true });
  const refused = await post(linkPath(10), "12345");
  assert.equal(refused.status, 402);
  assert.match(await refused.text(), /לא שולם/);

  failWith = Object.assign(new Error("timeout"), { name: "TimeoutError" });
  const unknown = await post(linkPath(10), "12345");
  assert.equal(unknown.status, 500);
  assert.match(await unknown.text(), /לא ידוע אם שולם/);
  failWith = null;
});

test("with saved cards, the page lists them and pays only with one of them", async () => {
  const path = new URL(createPayLink({ ...order(20), cards: [{ id: "7", label: "ויזה <x> · •••• 1234" }, { id: "8", label: "•••• 5678" }] })).pathname;
  const shown = await (await fetch(base + path)).text();
  assert.match(shown, /ויזה &#60;x&#62; · •••• 1234/);
  assert.doesNotMatch(shown, /checked/);
  const send = (body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  assert.equal((await send("code=12345")).status, 400);
  assert.equal((await send("code=12345&card=9")).status, 400);
  assert.equal((await send("code=12345&card=8")).status, 200);
  assert.deepEqual(paid.at(-1), [20, "12345", "8"]);
});

test("a line removed on the pay page leaves the link paying the cart as the club holds it now; emptying the cart ends the link", async (t) => {
  let lines = [];
  fake.removeFromCart = async (lineId) => void (lines = lines.filter((l) => l.line_id !== lineId));
  fake.preparePayment = async () => {
    if (!lines.length) throw Object.assign(new Error("העגלה ריקה."), { refused: true });
    return { source: "fake", title: "Fake club", lines, total: lines.reduce((sum, l) => sum + l.pay, 0), code: { label: "code", pattern: "\\d{5}" } };
  };
  t.after(() => {
    delete fake.removeFromCart;
    delete fake.preparePayment;
  });
  const remove = (path, lineId) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `remove=${encodeURIComponent(lineId)}`, redirect: "manual" });

  lines = [{ line_id: "fake:1", item: "a", qty: 1, pay: 30 }, { line_id: "fake:2", item: "b", qty: 1, pay: 50 }];
  let path = new URL(createPayLink(await fake.preparePayment())).pathname;
  assert.match(await (await fetch(base + path)).text(), /name="remove" value="fake:2"/);
  assert.equal((await remove(path, "fake:2")).status, 303);
  assert.match(await (await fetch(base + path)).text(), /לשלם 30 ₪/);
  assert.equal((await post(path, "12345")).status, 200);
  assert.deepEqual(paid.at(-1), [30, "12345"]);

  path = new URL(createPayLink(await fake.preparePayment())).pathname;
  assert.match(await (await remove(path, "fake:1")).text(), /הפריט הוסר/);
  assert.equal((await fetch(base + path)).status, 410);
});

test("a בהצדעה cart is read line by line and refused when it holds tickets or shipped goods", () => {
  const cart = [
    { categoryId: 1, categoryName: "שופרסל", quantity: 2, variant: { barCode: "9", name: "100 ₪", price: 85 } },
    { categoryId: 1, categoryName: "שופרסל", quantity: 0, variant: { barCode: "8", name: "200 ₪", price: 170 } },
    { categoryId: 2, categoryName: "סרט", quantity: 1, variant: { barCode: "3", name: "כרטיס", price: 30 } },
  ];
  const read = readCart(cart);
  assert.equal(read.total, 200);
  assert.deepEqual(read.lines.map((l) => [l.item, l.qty, l.pay]), [["שופרסל · 100 ₪", 2, 170], ["סרט · כרטיס", 1, 30]]);
  assert.equal(readCart([...cart].reverse()).cartKey, read.cartKey);
  assert.notEqual(readCart([cart[0]]).cartKey, read.cartKey);

  assert.throws(() => readCart([{ categoryId: 5, quantity: 2, tickets: [{}] }]), /כרטיסים/);
  assert.throws(() => readCart([{ categoryId: 6, quantity: 1, variant: { id: 1, price: 10, businessSubTypeId: 26 } }]), /נשלח הביתה/);
  assert.throws(() => readCart([]), /ריקה/);
});

test("the login page checks the details with the club, and says so either way", async () => {
  const form = (body) => fetch(base + "/login", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  assert.match(await (await fetch(base + "/login")).text(), /Fake club[\s\S]*name="password" type="password"/);

  assert.equal((await form("source=fake&id=12a&password=x")).status, 400);
  assert.equal(logins.length, 0);

  loginRefusal = Object.assign(new Error("wrong password"), { refused: true });
  const refused = await form("source=fake&id=123456789&password=bad");
  assert.equal(refused.status, 401);
  assert.match(await refused.text(), /wrong password/);
  assert.equal(signedIn, false);

  loginRefusal = null;
  const ok = await form("source=fake&id=123456789&password=good%26more");
  assert.equal(ok.status, 200);
  const okText = await ok.text();
  assert.match(okText, /Dana/);
  assert.doesNotMatch(okText, /good&more|good%26more/);
  assert.deepEqual(logins.at(-1), { id: "123456789", password: "good&more" });

  assert.equal((await form("source=fake&action=forget")).status, 200);
  assert.equal(signedIn, false);
  assert.equal((await fetch(base + "/login", { method: "POST", headers: { Origin: "https://evil.example" }, body: "source=fake&action=forget" })).status, 403);
  assert.equal((await fetch(base + "/mcp")).status, 404);
});

test("the vouchers page saves, shows and deletes a code, and shows it nowhere else", async (t) => {
  const before = process.env.DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vouchers-page-test-"));
  process.env.DATA_DIR = dir;
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (before === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = before;
  });
  const logs = [];
  for (const method of ["log", "error", "warn"]) t.mock.method(console, method, (...args) => logs.push(args.join(" ")));
  const file = path.join(dir, "own-vouchers.json");
  const { id } = own.add({ issuer: "<b>", title: "card", value: 100 });
  const send = (fields, headers = {}) =>
    fetch(`${base}/vouchers`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString(), redirect: "manual" });
  const get = () => fetch(`${base}/vouchers`);
  const code = "SECRET<code>&99";
  const cvv = "8071";
  const hidden = (html) => assert.ok(!html.includes("SECRET") && !html.includes(cvv));

  assert.equal(vouchersUrl(), "https://pay.example.com/vouchers");
  const saved = await send({ id, action: "save", code: ` ${code} `, cvv }, { Origin: "https://pay.example.com" });
  assert.deepEqual([saved.status, saved.headers.get("location")], [303, "/vouchers"]);
  assert.deepEqual(own.secret(id), { code, cvv });

  const listed = await get();
  assert.equal(listed.headers.get("cache-control"), "no-store");
  assert.match(listed.headers.get("content-security-policy"), /default-src 'none'/);
  const html = await listed.text();
  assert.match(html, /&#60;b&#62; · card/);
  assert.match(html, /קוד שמור/);
  hidden(html);

  const shown = await (await send({ id, action: "show" })).text();
  assert.match(shown, /SECRET&#60;code&#62;&#38;99/);
  assert.match(shown, /8071/);

  const content = fs.readFileSync(file, "utf8");
  for (const action of ["save", "show", "delete"]) {
    const refused = await send({ id, action, code: "other" }, { Origin: "https://evil.example" });
    assert.equal(refused.status, 403);
    hidden(await refused.text());
  }
  assert.equal((await fetch(`${base}/vouchers`, { method: "PUT" })).status, 405);
  for (const fields of [{}, { code: "x".repeat(501) }, { code: "SECRET-new", cvv: "12" }, { cvv: "abc8071" }]) {
    const bad = await send({ id, action: "save", ...fields });
    assert.equal(bad.status, 400);
    const body = await bad.text();
    hidden(body);
    assert.ok(!body.includes("xxxx"));
  }
  assert.equal((await send({ id, action: "nope" })).status, 400);
  assert.equal((await send({ id: "own:000000000000", action: "save", code: "1" })).status, 404);
  assert.equal(fs.readFileSync(file, "utf8"), content);

  assert.equal((await send({ id, action: "delete" })).status, 303);
  assert.deepEqual([own.secret(id), own.rows().length], [{}, 1]);

  own.remove(id);
  assert.equal((await send({ id, action: "save", code })).status, 404);
  assert.deepEqual(own.rows(), []);

  const junk = `{"SECRET`;
  fs.writeFileSync(file, junk);
  for (const res of [await get(), await send({ id, action: "save", code })]) {
    assert.equal(res.status, 500);
    const body = await res.text();
    assert.match(body, /own-vouchers\.json is damaged/);
    assert.ok(!body.includes("<form"));
    hidden(body);
  }
  assert.equal(fs.readFileSync(file, "utf8"), junk);
  hidden(logs.join());
});
