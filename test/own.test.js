import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import * as own from "../src/own.js";
import { remindOnce } from "../src/reminder.js";
import { createServer } from "../src/server.js";

const CODE = "ZQ-CODE-7731-XK";
const CVV = "90417";
const CARD = { issuer: "BuyMe", title: "Gift card from work", value: 300 };
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** A temporary data folder, no network, and a client connected to a server of its own. */
async function setup(t) {
  const before = process.env.DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-test-"));
  process.env.DATA_DIR = dir;
  const logs = [];
  for (const method of ["log", "error", "warn"]) t.mock.method(console, method, (...args) => logs.push(args.join(" ")));
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("offline");
  });
  const server = createServer();
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
    if (before === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = before;
  });
  const answers = [];
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const said = res.content[0].text;
    answers.push(said);
    return res.isError ? { error: said } : JSON.parse(said);
  };
  const file = path.join(dir, "own-vouchers.json");
  const read = () => fs.readFileSync(file, "utf8");
  const mine = async (args = {}) => (await call("my_vouchers", { source: "own", ...args }));
  const add = async (fields = {}) => (await call("add_voucher", { ...CARD, ...fields })).voucher;
  return { dir, file, read, call, mine, add, answers, logs };
}

test("an added voucher is listed by my_vouchers and expiring, marked as added by hand", async (t) => {
  const { call, mine, add } = await setup(t);
  const added = await add({ valid_until: day(10) });
  assert.match(added.id, /^own:[0-9a-f]{12}$/);
  assert.deepEqual([added.balance, added.status, added.added_by_hand, added.code_saved], [300, "issued", true, false]);

  for (const args of [{}, { source: "own" }]) {
    const rows = await call("my_vouchers", args);
    assert.deepEqual(rows.filter((r) => r.added_by_hand).map((r) => [r.id, r.item, r.code_url]), [[added.id, "BuyMe · Gift card from work", null]]);
  }
  assert.ok((await call("my_vouchers", { source: "behatsdaa" })).every((r) => !r.added_by_hand));
  assert.deepEqual((await call("expiring")).filter((r) => r.added_by_hand).map((r) => r.item), [added.item]);
  assert.equal((await mine({ brand: "BuyMe" })).length, 1);
  assert.equal((await mine({ brand: "Wolt" })).length, 0);
  assert.equal((await mine({ since: "2020-01-01" })).length, 0);
});

test("spending lowers the balance to the cent; a spent voucher leaves the open list", async (t) => {
  const { call, mine, add } = await setup(t);
  const { id } = await add({ value: 100 });
  const { voucher } = await call("update_voucher", { id, spend: 33.3 });
  assert.deepEqual([voucher.balance, voucher.status], [66.7, "partly_used"]);
  assert.equal((await call("update_voucher", { id, spend: 66.7 })).voucher.status, "used");
  assert.deepEqual(await mine(), []);
  assert.deepEqual((await mine({ status: "used" })).map((r) => r.id), [id]);
});

test("a past date is expired, no date stays open and never expires, and identical cards stay apart", async (t) => {
  const { call, mine, add } = await setup(t);
  const past = await add({ valid_until: "2020-01-01" });
  assert.equal(past.status, "expired");
  const [a, b] = [await add(), await add()];
  assert.deepEqual((await mine()).map((r) => [r.id, r.quantity]), [[a.id, 1], [b.id, 1]]);
  assert.equal((await call("expiring", { days: 365 })).filter((r) => r.added_by_hand).length, 0);
});

test("every refusal leaves the file as it was", async (t) => {
  const { call, read, add } = await setup(t);
  const { id } = await add();
  const unknown = (await add({ value: undefined })).id;
  const before = read();
  const refused = [
    ["add_voucher", { ...CARD, issuer: "  " }],
    ["add_voucher", { ...CARD, value: -1 }],
    ["add_voucher", { ...CARD, balance: 301 }],
    ["add_voucher", { ...CARD, valid_until: "2027-02-30" }],
    ["add_voucher", { ...CARD, note: "card 4580 1234-5678 9012" }],
    ["update_voucher", { id: "own:000000000000", note: "x" }],
    ["update_voucher", { id }],
    ["update_voucher", { id, balance: 301 }],
    ["update_voucher", { id, value: 200 }],
    ["update_voucher", { id, spend: 301 }],
    ["update_voucher", { id, spend: 1, balance: 5 }],
    ["update_voucher", { id: unknown, spend: 1 }],
    ["update_voucher", { id, title: "123456789012" }],
    ["remove_voucher", { id: "own:000000000000" }],
  ];
  for (const [name, args] of refused) {
    const said = await call(name, args);
    assert.ok(said.error, `${name} ${JSON.stringify(args)}`);
    assert.doesNotMatch(said.error, /4580|123456789012/);
    assert.equal(read(), before);
  }
  assert.match((await call("update_voucher", { id, spend: 301 })).error, /300/);
});

test("an amount too large to read back is refused and the file stays", async (t) => {
  const { read, call, add } = await setup(t);
  const { id } = await add();
  const before = read();

  for (const args of [{ value: 1e307 }, { balance: 1e307 }, { spend: 1e307 }]) {
    assert.match((await call("update_voucher", { id, ...args })).error, /1000000/);
  }
  assert.match((await call("add_voucher", { ...CARD, value: 1e307 })).error, /1000000/);
  // Past the tools' limit, the write itself refuses what a later read would call damaged.
  assert.throws(() => own.add({ ...CARD, value: 1e307 }), /can't be read back/);
  assert.throws(() => own.update(id, { balance: 1e307, value: null }), /can't be read back/);
  assert.equal(read(), before);
  assert.equal(own.rows().length, 1);
});

test("null clears a field", async (t) => {
  const { call, add } = await setup(t);
  const { id } = await add({ valid_until: day(5), note: "n" });
  const { voucher } = await call("update_voucher", { id, value: null, balance: null, valid_until: null, note: null });
  assert.deepEqual(["value" in voucher, voucher.balance_known, "valid_until" in voucher, "note" in voucher], [false, false, false, false]);
});

test("no answer holds a saved code or CVV, and a code is not a tool argument", async (t) => {
  const { call, read, add, answers } = await setup(t);
  const added = await add({ code: "INVENTED-CODE", cvv: "111" });
  await call("update_voucher", { id: added.id, note: "n", code: "INVENTED-CODE" });
  assert.doesNotMatch(read() + answers.join(), /INVENTED/);

  assert.equal(own.setSecret(added.id, { code: CODE, cvv: CVV }), true);
  answers.length = 0;
  await call("add_voucher", { ...CARD, issuer: `shop ${CODE}`, note: `it is ${CODE}` });
  await call("update_voucher", { id: added.id, title: `t ${CODE}` });
  await call("my_vouchers");
  await call("expiring", { days: 365 });
  const removed = await call("remove_voucher", { id: added.id });
  assert.equal(removed.code_was_saved, true);
  assert.equal(answers.length, 5);
  assert.ok(!answers.join().includes(CODE) && !answers.join().includes(CVV));
  assert.match(answers[0], /it is …/);
});

test("changes made at once all apply", async (t) => {
  const { call, mine, add } = await setup(t);
  const { id } = await add({ value: 100 });
  await Promise.all(Array.from({ length: 10 }, () => call("update_voucher", { id, spend: 5 })));
  await Promise.all(Array.from({ length: 10 }, () => add()));
  const rows = await mine();
  assert.equal(rows.length, 11);
  assert.equal(rows.find((r) => r.id === id).balance, 50);
});

test("the file is 0600 after every kind of change, and a leftover temp file does no harm", async (t) => {
  const { file, call, mine, add } = await setup(t);
  const mode = () => fs.statSync(file).mode & 0o777;
  fs.writeFileSync(`${file}.tmp`, "half", { mode: 0o644 });
  const { id } = await add();
  assert.equal(mode(), 0o600);
  assert.equal(fs.existsSync(`${file}.tmp`), false);
  for (const change of [() => call("update_voucher", { id, note: "x" }), () => own.setSecret(id, { code: CODE })]) {
    fs.chmodSync(file, 0o644);
    await change();
    assert.equal(mode(), 0o600);
  }
  fs.writeFileSync(`${file}.tmp`, "half");
  assert.equal((await mine()).length, 1);
});

test("a damaged file is reported, never overwritten and never quoted", async (t) => {
  const { file, read, call, answers, logs } = await setup(t);
  const marker = "MARKER-CODE";
  const bad = [
    `{"version":1,"vouchers":[{"secret":{"code":"${marker}"`,
    `{"version":1,"vouchers":[{"code":${marker}}]}`,
    "",
    `{"version":2,"vouchers":[],"x":"${marker}"}`,
    `{"version":1,"vouchers":[{"id":"own:a","issuer":"${marker}","title":"t","balance":"5"}]}`,
  ];
  for (const content of bad) {
    fs.writeFileSync(file, content);
    for (const [name, args] of [["add_voucher", CARD], ["update_voucher", { id: "own:a", note: "x" }], ["remove_voucher", { id: "own:a" }]]) {
      assert.match((await call(name, args)).error, /own-vouchers\.json is damaged/);
    }
    assert.throws(() => own.setSecret("own:a", { code: "1" }), /damaged/);
    const rows = await call("my_vouchers");
    assert.ok(rows.some((r) => r.source === "בהצדעה"), "the clubs' rows are still there");
    assert.deepEqual(rows.filter((r) => r.source === own.SOURCE).map((r) => /damaged/.test(r.error)), [true]);
    assert.ok((await call("expiring")).some((r) => r.source === own.SOURCE && r.error));
    assert.equal(read(), content);
  }
  assert.ok(![...answers, ...logs].join().includes(marker));
});

test("a failed write leaves the old file and no temp file", async (t) => {
  const { dir, read, call, add } = await setup(t);
  const { id } = await add();
  const before = read();
  t.mock.method(fs, "renameSync", () => {
    throw new Error("disk full");
  });
  assert.match((await call("update_voucher", { id, spend: 1 })).error, /disk full/);
  assert.equal(read(), before);
  assert.deepEqual(fs.readdirSync(dir), ["own-vouchers.json"]);
});

test("removing takes the voucher and its code out of the file, and only that one", async (t) => {
  const { read, call, add } = await setup(t);
  const [a, b] = [await add(), await add()];
  own.setSecret(a.id, { code: CODE, cvv: CVV });
  assert.equal((await call("remove_voucher", { id: a.id })).removed.id, a.id);
  assert.ok(!read().includes(a.id) && !read().includes(CODE) && !read().includes(CVV));
  assert.ok(read().includes(b.id));
  assert.ok((await call("remove_voucher", { id: a.id })).error);
});

test("the reminder tells about a hand-added voucher, and about a damaged file", async (t) => {
  const { file, add } = await setup(t);
  const { id } = await add({ valid_until: "2027-01-02", note: "private note" });
  await add({ valid_until: "2027-01-02" });
  own.setSecret(id, { code: CODE });
  const sent = [];
  const send = async (url, init) => {
    sent.push(JSON.parse(init.body).text);
    return new Response('{"ok":true}');
  };
  const run = (date) => remindOnce({ token: "1:a", chatId: "2", days: [14], hour: 9 }, { sources: [], now: new Date(`${date}T10:00:00Z`), fetch: send });
  await run("2026-12-24");
  assert.equal(sent[0].split("BuyMe · Gift card from work").length - 1, 2);
  assert.ok(!sent[0].includes(CODE) && !sent[0].includes("private note"));
  await add({ valid_until: "2027-01-02" });
  await run("2026-12-25");
  assert.equal(sent[1].split("BuyMe").length - 1, 1, "a third identical card is new");
  fs.writeFileSync(file, "junk");
  await run("2026-12-26");
  assert.match(sent[2], /לא ניתן היה לבדוק את: נוסף ידנית/);
});
