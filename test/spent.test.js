import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-spent-"));
const dir = path.join(root, "data"); // not created up front
const file = path.join(dir, "spent.json");
const tmp = `${file}.tmp`;
Object.assign(process.env, { CLUBS_ALLOW_PAY: "1", CLUBS_PAY_URL: "https://pay.example.com", DATA_DIR: dir, CLUBS_MAX_ORDER_ILS: "500", CLUBS_MAX_DAY_ILS: "600" });
const { readSpent, writeSpent } = await import("../src/spent.js");
const { capProblem, createPayLink, createWebHandler, payOutcome } = await import("../src/web.js");
const { israelDate } = await import("../src/rank.js");

let pay; // what the fake club does with a payment
let calls = 0;
const fake = {
  id: "fake",
  async pay() {
    calls++;
    await pay?.();
    return { note: "ok" };
  },
};
// A second club, since one club has only one live link and one charge at a time.
const server = http.createServer(createWebHandler([fake, { ...fake, id: "other" }]));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

test.beforeEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  pay = undefined;
  calls = 0;
});
test.after(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const link = (total, source = "fake") => new URL(createPayLink({ source, title: "Fake club", lines: [], total, code: { label: "code", pattern: "\\d{5}" } })).pathname;
const post = async (pathname) => {
  const res = await fetch(base + pathname, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "code=12345" });
  return { status: res.status, text: await res.text() };
};
const outcome = (pathname) => payOutcome(pathname.split("/").at(-1));
const stored = () => JSON.parse(fs.readFileSync(file, "utf8"));
const put = (content) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, content);
};
const failing = (props) => async () => {
  throw Object.assign(new Error("no"), props);
};

test("a missing file is a first start, and the first write creates the folder and the file", () => {
  assert.equal(readSpent("2026-12-24"), 0);
  writeSpent("2026-12-24", 150);
  assert.deepEqual(stored(), { day: "2026-12-24", total: 150 });
  assert.equal(readSpent("2026-12-24"), 150);
  assert.equal(readSpent("2026-12-25"), 0);
});

test("the file has mode 0600, also over an older file or leftover with a wider one", () => {
  put("{}");
  fs.writeFileSync(tmp, "");
  fs.chmodSync(file, 0o644);
  fs.chmodSync(tmp, 0o644);
  writeSpent("2026-12-24", 1);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a damaged, unreadable or future-dated file throws", () => {
  const bad = ["", "{", "null", '{"total":1}', '{"day":"2026-12-24","total":"1"}', '{"day":"2026-12-24","total":-1}', '{"day":"2026-12-25","total":0}'];
  for (const content of bad) {
    put(content);
    assert.throws(() => readSpent("2026-12-24"), undefined, content);
  }
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.throws(() => readSpent("2026-12-24"));
});

test("the total survives a restart", async () => {
  assert.equal((await post(link(400))).status, 200);
  const restarted = await import("../src/web.js?restart");
  assert.match(restarted.capProblem(201), /כבר שולמו היום 400 ₪/);
  assert.equal(restarted.capProblem(200), null);
});

test("the amount is on disk before the club is called", async () => {
  let during;
  pay = async () => (during = stored().total);
  await post(link(100));
  assert.equal(during, 100);
  assert.equal(stored().total, 100);
});

test("an unknown outcome stays counted; a refusal takes back only its own amount", async () => {
  await post(link(100));
  pay = failing({ name: "TimeoutError" });
  assert.equal((await post(link(200))).status, 500);
  assert.equal(stored().total, 300);
  pay = failing({ refused: true });
  assert.equal((await post(link(50))).status, 402);
  assert.equal(stored().total, 300);
});

test("a second payment while the first is still paying cannot pass the limit with it", async () => {
  let open, entered;
  const inside = new Promise((r) => (entered = r));
  pay = () => new Promise((r) => ((open = r), entered()));
  const first = post(link(400));
  await inside;
  const second = await post(link(400, "other"));
  open();
  assert.equal(second.status, 403);
  assert.equal((await first).status, 200);
  assert.equal(calls, 1);
  assert.equal(stored().total, 400);
});

test("a damaged file refuses payment and is left as it was", async () => {
  put("{");
  const pathname = link(10);
  const { status, text } = await post(pathname);
  assert.equal(status, 403);
  assert.match(text, /לא ניתן לקרוא/);
  assert.equal(calls, 0);
  assert.equal(outcome(pathname).status, "not_paid");
  assert.equal(fs.readFileSync(file, "utf8"), "{");
});

test("a file that cannot be written refuses payment", async () => {
  fs.mkdirSync(tmp, { recursive: true });
  const { status, text } = await post(link(10));
  assert.equal(status, 403);
  assert.match(text, /לא ניתן לשמור/);
  assert.equal(calls, 0);
});

test("when a refused amount cannot be taken back, it stays counted and the page still says refused", async () => {
  pay = async () => {
    fs.mkdirSync(tmp);
    throw Object.assign(new Error("no"), { refused: true });
  };
  assert.equal((await post(link(10))).status, 402);
  assert.equal(stored().total, 10);
});

test("a refusal that arrives after midnight leaves the new day at zero", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T21:59:00Z") });
  pay = async () => {
    t.mock.timers.setTime(Date.parse("2026-12-24T22:01:00Z"));
    throw Object.assign(new Error("no"), { refused: true });
  };
  assert.equal((await post(link(10))).status, 402);
  assert.equal(readSpent(israelDate()), 0);
});

test("a total that is not a number refuses", async () => {
  assert.match((await post(link(NaN))).text, /לא תקין/);
  assert.equal(calls, 0);
  assert.equal(fs.existsSync(file), false);
});

const setLimits = (t, limits) => {
  const before = { CLUBS_MAX_ORDER_ILS: process.env.CLUBS_MAX_ORDER_ILS, CLUBS_MAX_DAY_ILS: process.env.CLUBS_MAX_DAY_ILS };
  t.after(() => Object.assign(process.env, before));
  for (const [name, value] of Object.entries(limits)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
};

for (const name of ["CLUBS_MAX_ORDER_ILS", "CLUBS_MAX_DAY_ILS"]) {
  for (const value of ["300 ILS", "abc", "Infinity", "-1", "   "]) {
    test(`${name}="${value}" refuses payment and names the setting`, async (t) => {
      setLimits(t, { [name]: value });
      const pathname = link(10);
      const { status, text } = await post(pathname);
      assert.equal(status, 403);
      assert.ok(text.includes(name));
      assert.equal(outcome(pathname).status, "not_paid");
      assert.equal(calls, 0);
      assert.equal(fs.existsSync(file), false);
      // The path `buy` takes, which refuses whatever the total.
      assert.ok(capProblem(0).includes(name));
    });
  }
}

test("a refusal for an unusable limit leaves the record as it was", async (t) => {
  const record = JSON.stringify({ day: israelDate(), total: 100 });
  put(record);
  setLimits(t, { CLUBS_MAX_ORDER_ILS: "300 ILS" });
  assert.equal((await post(link(10))).status, 403);
  assert.equal(fs.readFileSync(file, "utf8"), record);
});

test("a limit of 0 is usable: nothing above 0 is paid", (t) => {
  setLimits(t, { CLUBS_MAX_ORDER_ILS: "0" });
  assert.equal(capProblem(0), null);
  assert.match(capProblem(0.01), /להזמנה אחת \(0 ₪\)/);
});

for (const [how, value] of [["unset", undefined], ["empty", ""]]) {
  test(`${how} limits are 300 an order and 600 a day`, (t) => {
    setLimits(t, { CLUBS_MAX_ORDER_ILS: value, CLUBS_MAX_DAY_ILS: value });
    assert.equal(capProblem(300), null);
    assert.equal(capProblem(300.00000000000006), null);
    assert.match(capProblem(300.01), /להזמנה אחת \(300 ₪\)/);
    writeSpent(israelDate(), 300);
    assert.equal(capProblem(300), null);
    writeSpent(israelDate(), 300.01);
    assert.match(capProblem(300), /התקרה היומית \(600 ₪/);
  });
}

for (const [season, before, midnight] of [
  ["winter", "2026-12-24T21:59:59Z", "2026-12-24T22:00:00Z"],
  ["summer", "2026-07-14T20:59:59Z", "2026-07-14T21:00:00Z"],
]) {
  test(`the day starts again at midnight in Israel (${season})`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(before) });
    writeSpent(israelDate(), 600);
    assert.notEqual(capProblem(1), null);
    t.mock.timers.setTime(Date.parse(midnight));
    assert.equal(capProblem(1), null);
  });
}
