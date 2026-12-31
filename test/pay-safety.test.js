import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-safety-"));
Object.assign(process.env, { CLUBS_ALLOW_PAY: "1", CLUBS_PAY_URL: "https://pay.example.com", DATA_DIR: dir });
delete process.env.CLUBS_KEEP_SIGNED_IN;
const { createPayLink, createWebHandler, payInProgress, payOutcome } = await import("../src/web.js");
const { club: nofshonit } = await import("../src/sources/nofshonit.js");

let pay;
const fake = { id: "fake", pay: () => pay() };
const server = http.createServer(createWebHandler([fake]));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
test.after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const link = () => new URL(createPayLink({ source: "fake", title: "Fake club", lines: [], total: 1, code: { label: "code", pattern: "\\d{3}" } })).pathname;
const post = (pathname) => fetch(`http://127.0.0.1:${port}${pathname}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "code=123" });
const state = (pathname) => payOutcome(pathname.split("/").at(-1)).status;

test("a newer link replaces a waiting one, and none is made while a charge is under way", async () => {
  const old = link();
  const current = link();
  assert.equal(state(old), "replaced");
  assert.equal((await post(old)).status, 410);
  let finish, entered;
  const inside = new Promise((r) => (entered = r));
  pay = () => new Promise((r) => ((finish = r), entered()));
  const paying = post(current);
  await inside;
  assert.equal(payInProgress("fake"), true);
  assert.throws(link, /under way/);
  finish({});
  assert.equal((await paying).status, 200);
  assert.equal(payInProgress("fake"), false);
});

test("after five refusals a club takes no more payments that day", async () => {
  let calls = 0;
  pay = async () => {
    calls++;
    throw Object.assign(new Error("wrong code"), { refused: true });
  };
  for (let i = 0; i < 5; i++) assert.equal((await post(link())).status, 402);
  assert.equal((await post(link())).status, 403);
  assert.equal(calls, 5);
});

test("the pages answer only for their own address or this machine's", async () => {
  const get = (host) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port, path: "/login", headers: { Host: host } }, (res) => resolve(res.resume().statusCode)).on("error", reject));
  assert.equal(await get("pay.example.com"), 200);
  assert.equal(await get(`localhost:${port}`), 200);
  assert.equal(await get("rebound.example.net"), 403);
});

test("a charge the club answers unclearly is unknown, never paid or refused", async (t) => {
  let answer;
  const cart = [{ categoryId: 1, categoryName: "x", quantity: 1, variant: { barCode: "9", name: "y", price: 5 } }];
  t.mock.method(globalThis, "fetch", async (url) => {
    const p = new URL(url).pathname.replace(/^\/api/, "");
    if (p === "/order/purchase") return answer();
    const data = p === "/shoppingBasket/getCart" ? cart : { firstName: "x", hasPinCode: true };
    return new Response(JSON.stringify({ status: true, data }));
  });
  fs.writeFileSync(path.join(dir, "t.json"), JSON.stringify({ id: "000000018", key: (await import("node:crypto")).generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) }));
  const source = nofshonit({ id: "t", name: "T", site: "https://t.example", api: "https://api.t.example/api", organizationId: "1" });
  const order = await source.preparePayment();
  for (const [body, status] of [[{ title: "Server Error" }, 500], [{ status: false }, 502], [{ message: "?" }, 200]]) {
    answer = () => new Response(JSON.stringify(body), { status });
    await assert.rejects(source.pay(order, "12345"), (e) => !e.refused && /no clear answer/.test(e.message));
  }
  answer = () => new Response(JSON.stringify({ status: false, errorDescription: "no for member 123456789" }));
  await assert.rejects(source.pay(order, "12345"), (e) => e.refused && !e.message.includes("123456789"));
});
