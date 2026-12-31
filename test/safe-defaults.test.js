// What a fresh install does with nothing switched on, and what the servers give away when something goes wrong.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

// The developer's own shell settings must not change a result: cleared before the modules read them, restored after.
const TOUCHED = [
  "DATA_DIR",
  "MCP_AUTH_TOKEN",
  "CLUBS_ALLOW_PAY",
  "CLUBS_PAY_URL",
  "CLUBS_KEEP_SIGNED_IN",
  "CLUBS_MAX_ORDER_ILS",
  "CLUBS_MAX_DAY_ILS",
  "CLUBS_REMINDER_DAYS",
  "CLUBS_REMINDER_HOUR",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
];
const before = Object.fromEntries(TOUCHED.map((name) => [name, process.env[name]]));
for (const name of TOUCHED) delete process.env[name];
const data = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-defaults-"));
process.env.DATA_DIR = data;
test.after(() => {
  for (const [name, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(data, { recursive: true, force: true });
});

const { createHttpHandler, createServer, SOURCES } = await import("../src/server.js");
const { createPayLink, createWebHandler, payEnabled } = await import("../src/web.js");
const { club: finitiClub } = await import("../src/sources/finiti.js");
const { reminderConfig, startReminder } = await import("../src/reminder.js");

const PAGES = "https://pay.example.com";

function setEnv(t, name, value) {
  const old = process.env[name];
  const put = (v) => (v === undefined ? delete process.env[name] : (process.env[name] = v));
  put(value);
  t.after(() => put(old));
}

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return server.address().port;
}

test("paying is off unless CLUBS_ALLOW_PAY is exactly 1", (t) => {
  setEnv(t, "CLUBS_PAY_URL", PAGES);
  for (const value of [undefined, "", "0", "true", "yes"]) {
    setEnv(t, "CLUBS_ALLOW_PAY", value);
    assert.equal(payEnabled(), false, JSON.stringify(value));
  }
  setEnv(t, "CLUBS_ALLOW_PAY", "1");
  assert.equal(payEnabled(), true);
});

test("with paying off, buy returns no pay link and never prepares a payment", async (t) => {
  setEnv(t, "CLUBS_PAY_URL", PAGES);
  let prepared = 0;
  SOURCES.push({
    id: "fake",
    name: "Fake club",
    addToCart: async () => ({ added: true, line_id: "fake:1", item: "voucher" }),
    preparePayment: async () => {
      prepared++;
      return { source: "fake", title: "Fake club", lines: [], total: 1, code: { label: "code" } };
    },
    pay: async () => ({}),
  });
  t.after(() => SOURCES.pop());
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
  t.after(() => client.close());
  const bought = JSON.parse((await client.callTool({ name: "buy", arguments: { offer_id: "fake:1" } })).content[0].text);
  assert.equal(bought.added, true);
  assert.equal("pay_link" in bought, false);
  assert.equal(prepared, 0);
});

const finiti = () => finitiClub({ id: "keep", name: "Keep", site: "https://keep.example", sendCode: async () => ({ answer: { status_code: 0 } }), checkCode: () => ["/member/otp-validate", {}] });
const sessionFile = path.join(data, "keep-session.json");

test("keeping signed in is off by default: a sign-in saves no session and a saved one is not loaded", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ status_code: 0, member_info: { first_name: "Dana" } })));
  const page = {
    evaluate: async (fn, args) => (args ? { status: 200, text: JSON.stringify({ status_code: 0 }) } : "test-agent"),
    context: () => ({ cookies: async () => [{ domain: ".keep.example", name: "keep_session", value: "s" }] }),
  };
  for (const value of [undefined, "0"]) {
    setEnv(t, "CLUBS_KEEP_SIGNED_IN", value);
    fs.rmSync(sessionFile, { force: true });
    const source = finiti();
    await source.login({ id: "18" }, async () => ({ page, close: async () => {} }));
    assert.deepEqual(await source.finishLogin({ code: "1234" }), { who: "Dana" });
    assert.equal(fs.existsSync(sessionFile), false, JSON.stringify(value));

    fs.writeFileSync(sessionFile, JSON.stringify({ ua: "test-agent", at: 0, who: "Dana", jar: [["keep_session", "s"]] }));
    assert.notEqual(finiti().status().signed_in, true, JSON.stringify(value));
  }
});

test("the Telegram reminder is off by default: no config and no timer", (t) => {
  setEnv(t, "TELEGRAM_BOT_TOKEN", undefined);
  setEnv(t, "TELEGRAM_CHAT_ID", undefined);
  const timeouts = t.mock.method(globalThis, "setTimeout");
  const intervals = t.mock.method(globalThis, "setInterval");
  assert.equal(reminderConfig({}), null);
  startReminder(SOURCES);
  assert.equal(timeouts.mock.callCount(), 0);
  assert.equal(intervals.mock.callCount(), 0);
});

const TOKEN = "configured-token-0123456789";

test("the HTTP server does not start without a token of 16 or more characters", () => {
  for (const token of [undefined, "", "x".repeat(15)]) {
    assert.throws(() => createHttpHandler({ MCP_AUTH_TOKEN: token }), /MCP_AUTH_TOKEN/);
  }
  assert.equal(typeof createHttpHandler({ MCP_AUTH_TOKEN: "x".repeat(16) }), "function");
});

const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
const mcpHeaders = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

/** Fails when the answer, its headers or anything logged holds one of the secrets. */
async function noLeak(res, logs, secrets) {
  const body = await res.text();
  const said = [body, JSON.stringify([...res.headers]), ...logs()].join("\n");
  for (const secret of secrets) assert.equal(said.includes(secret), false, `leaked ${secret}`);
  return body;
}

function captureErrors(t) {
  const errors = t.mock.method(console, "error", () => {});
  return () => errors.mock.calls.flatMap((c) => c.arguments.map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a)}` : String(a))));
}

test("/mcp answers 401 with an empty body to a missing or wrong token, and says nothing of either", async (t) => {
  const logs = captureErrors(t);
  const base = `http://127.0.0.1:${await listen(t, createHttpHandler({ MCP_AUTH_TOKEN: TOKEN }))}`;
  const supplied = "supplied-token-9876543210ab";
  assert.equal(supplied.length, TOKEN.length);
  const wrong = [
    undefined,
    `Bearer ${supplied}`,
    `Bearer ${TOKEN.slice(0, -1)}`,
    `Bearer ${TOKEN}x`,
    TOKEN,
    `Basic ${Buffer.from(`user:${TOKEN}`).toString("base64")}`,
  ];
  for (const authorization of wrong) {
    for (const method of ["POST", "GET"]) {
      const res = await fetch(`${base}/mcp`, { method, headers: authorization ? { Authorization: authorization } : {}, body: method === "POST" ? initialize : undefined });
      assert.equal(res.status, 401, `${method} ${authorization}`);
      assert.equal(await noLeak(res, logs, [TOKEN, supplied]), "");
    }
  }
});

test("with the right token /mcp takes POST only; /healthz is open and other paths are not found", async (t) => {
  const base = `http://127.0.0.1:${await listen(t, createHttpHandler({ MCP_AUTH_TOKEN: TOKEN }))}`;
  assert.equal((await fetch(`${base}/mcp`, { headers: mcpHeaders })).status, 405);
  const started = await fetch(`${base}/mcp`, { method: "POST", headers: mcpHeaders, body: initialize });
  assert.equal(started.status, 200);
  assert.match(await started.text(), /il-clubs/);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/other`)).status, 404);
});

test("HTTP errors after the token check do not echo the token or the body", async (t) => {
  const logs = captureErrors(t);
  const port = await listen(t, createHttpHandler({ MCP_AUTH_TOKEN: TOKEN }));
  const url = `http://127.0.0.1:${port}/mcp`;
  const marker = "marker-secret-in-body";

  const invalid = await fetch(url, { method: "POST", headers: mcpHeaders, body: `{"code": "${marker}` });
  assert.equal(invalid.status, 400);
  assert.equal(await noLeak(invalid, logs, [TOKEN, marker]), "Invalid JSON");

  // The server drops an oversized request, so the client may see a closed connection instead of the 413.
  const big = await fetch(url, { method: "POST", headers: mcpHeaders, body: marker.repeat(60_000) }).catch((e) => e);
  if (big instanceof Error) assert.equal(`${big.message} ${big.cause?.message}`.includes(TOKEN), false);
  else {
    assert.equal(big.status, 413);
    await noLeak(big, logs, [TOKEN, marker]);
  }

  // fetch would tidy the path, so it is sent raw: "//" is no URL, and must not throw.
  const failed = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "//", headers: mcpHeaders }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve(new Response(body, { status: res.statusCode, headers: res.headers })));
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(failed.status, 404);
  assert.equal(await noLeak(failed, logs, [TOKEN]), "");
  assert.deepEqual(logs(), []);
});

test("a payment that fails without a refusal shows and logs nothing of the typed code", async (t) => {
  setEnv(t, "CLUBS_PAY_URL", PAGES);
  const logs = captureErrors(t);
  const code = "48151";
  let tried = 0;
  const source = {
    id: "fake",
    pay: async (order, typed) => {
      tried++;
      throw new Error(`the club choked on ${typed}`);
    },
  };
  const base = `http://127.0.0.1:${await listen(t, createWebHandler([source]))}`;
  const link = createPayLink({ source: "fake", title: "Fake club", lines: [{ item: "voucher", qty: 1, pay: 1 }], total: 1, code: { label: "code", pattern: "\\d{5}" } });
  const res = await fetch(base + new URL(link).pathname, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `code=${code}` });
  assert.equal(res.status, 500);
  assert.equal(tried, 1);
  // The link holds a random id that could contain the digits by chance, but it is in neither the page nor the logs.
  await noLeak(res, logs, [code]);
});

const repoFile = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

test("compose.yaml stands alone and publishes its ports on localhost only", () => {
  // Comments out: they may name what the file itself must not use.
  const compose = repoFile("compose.yaml").replace(/(^|\s)#.*$/gm, "");
  const ports = compose.match(/^ +ports:\n((?: +- .*\n)+)/m)?.[1].trim().split("\n") ?? [];
  assert.equal(ports.length, 2);
  for (const line of ports) assert.match(line.trim(), /^- "127\.0\.0\.1:\d+:\d+"$/);
  assert.doesNotMatch(compose, /proxy-network|traefik|network_mode/i);
  assert.match(compose, /^ +image: ghcr\.io\/enudler\/il-clubs-mcp:latest$/m);
  assert.match(compose, /^ +build: \. *$/m);
});

test("the package's command exists and starts with a shebang", () => {
  const { bin } = JSON.parse(repoFile("package.json"));
  assert.match(repoFile(bin["il-clubs-mcp"]), /^#!\/usr\/bin\/env node\n/);
});
