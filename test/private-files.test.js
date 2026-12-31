import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { club as finitiClub } from "../src/sources/finiti.js";
import { club as nofshonitClub } from "../src/sources/nofshonit.js";

/** A DATA_DIR of the test's own, under the usual umask, so a file written with default rights would show as 0644. */
function tempData(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clubs-private-"));
  const before = process.env.DATA_DIR;
  const umask = process.umask(0o022);
  process.env.DATA_DIR = dir;
  t.after(() => {
    process.umask(umask);
    if (before === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

const mode = (file) => fs.statSync(file).mode & 0o777;

function loose(file, content = "x") {
  fs.writeFileSync(file, content);
  fs.chmodSync(file, 0o644);
}

function keeping(t, value = "1") {
  const before = process.env.CLUBS_KEEP_SIGNED_IN;
  process.env.CLUBS_KEEP_SIGNED_IN = value;
  t.after(() => {
    if (before === undefined) delete process.env.CLUBS_KEEP_SIGNED_IN;
    else process.env.CLUBS_KEEP_SIGNED_IN = before;
  });
}

const finiti = () => finitiClub({ id: "keep", name: "Keep", site: "https://keep.example", sendCode: async () => ({ answer: { status_code: 0 } }), checkCode: () => ["/member/otp-validate", {}] });

async function finitiSignIn(t, source) {
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ status_code: 0, member_info: { first_name: "דנה" } })));
  const page = {
    evaluate: async (fn, args) => (args ? { status: 200, text: JSON.stringify({ status_code: 0 }) } : "test-agent"),
    context: () => ({ cookies: async () => [{ domain: ".keep.example", name: "keep_session", value: "s" }] }),
  };
  await source.login({ id: "18" }, async () => ({ page, close: async () => {} }));
  assert.deepEqual(await source.finishLogin({ code: "1234" }), { who: "דנה" });
}

const savedSession = JSON.stringify({ ua: "test-agent", at: 0, who: "דנה", jar: [["keep_session", "s"]] });

test("session file: an existing one is narrowed at start, still loads, and every save narrows it again", async (t) => {
  const file = path.join(tempData(t), "keep-session.json");
  keeping(t);
  loose(file, savedSession);
  const source = finiti();
  assert.equal(mode(file), 0o600);
  assert.equal(source.status().signed_in, true);
  fs.chmodSync(file, 0o644);
  await finitiSignIn(t, source);
  assert.equal(mode(file), 0o600);
});

test("session file: a missing data folder is created", async (t) => {
  process.env.DATA_DIR = path.join(tempData(t), "not", "there");
  keeping(t);
  await finitiSignIn(t, finiti());
  assert.equal(mode(path.join(process.env.DATA_DIR, "keep-session.json")), 0o600);
});

test("session file: with keeping signed in off, an existing file is still narrowed and none is written", async (t) => {
  const file = path.join(tempData(t), "keep-session.json");
  keeping(t, "0");
  loose(file, savedSession);
  const source = finiti();
  assert.equal(mode(file), 0o600);
  assert.equal(source.status().signed_in, false);
  fs.rmSync(file);
  await finitiSignIn(t, source);
  assert.equal(fs.existsSync(file), false);
});

const PICTURE = Buffer.from("png bytes");

const nofshonit = (openPage, id = "pic") => nofshonitClub({ id, name: "Pic", site: "https://pic.example", api: "https://api.pic.example", organizationId: "1", openPage });

/** A club page where no SMS goes out: the captcha frame never shows up. */
function failingPage(screenshot = async () => PICTURE) {
  const locator = (selector) => {
    const found = {
      selector,
      first: () => found,
      waitFor: async () => {
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      },
      isVisible: async () => false,
      allInnerTexts: async () => [],
    };
    return found;
  };
  const seen = { shots: [], closed: 0 };
  const page = {
    locator,
    getByText: (text) => ({ text }),
    waitForTimeout: async () => {},
    on: () => {},
    screenshot: async (options) => (seen.shots.push(options), screenshot(options)),
  };
  const browser = { close: async () => seen.closed++ };
  return { seen, openPage: async () => ({ browser, page }) };
}

async function failSignIn(t, source) {
  t.mock.method(console, "error", () => {});
  await assert.rejects(source.login({ id: "18" }), /לא נשלח קוד/);
}

test("picture: a failed sign-in keeps it private from the start, with the ID covered, creating the folder", async (t) => {
  process.env.DATA_DIR = path.join(tempData(t), "not", "there");
  const file = path.join(process.env.DATA_DIR, "pic-login.png");
  const renamed = [];
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => (renamed.push([mode(from), to]), rename(from, to)));
  const { seen, openPage } = failingPage();
  await failSignIn(t, nofshonit(openPage));
  assert.deepEqual(fs.readFileSync(file), PICTURE);
  assert.equal(mode(file), 0o600);
  assert.deepEqual(renamed, [[0o600, file]], "private before it takes the picture's name");
  const [options] = seen.shots;
  assert.equal(options.path, undefined, "Playwright writes no file of its own");
  assert.deepEqual(options.mask.map((m) => m.selector ?? m.text), ["input", "18"]);
});

test("picture: an old readable one and a leftover temporary file end as one private picture", async (t) => {
  const dir = tempData(t);
  const source = nofshonit(failingPage().openPage);
  loose(path.join(dir, "pic-login.png"), "old");
  loose(path.join(dir, "pic-login.png.tmp"), "half");
  await failSignIn(t, source);
  assert.deepEqual(fs.readdirSync(dir), ["pic-login.png"]);
  assert.equal(mode(path.join(dir, "pic-login.png")), 0o600);
});

test("picture: a failed capture or write leaves the refusal as it was", async (t) => {
  const dir = tempData(t);
  const broken = failingPage(async () => {
    throw new Error("no screen");
  });
  await failSignIn(t, nofshonit(broken.openPage));
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(broken.seen.closed, 1);

  fs.mkdirSync(path.join(dir, "pic-login.png"));
  const blocked = failingPage();
  await failSignIn(t, nofshonit(blocked.openPage));
  assert.deepEqual(fs.readdirSync(dir), ["pic-login.png"], "no temporary file is left");
  assert.equal(blocked.seen.closed, 1);
});

/** Signs in by SMS against a fake club that accepts, or refuses, the server's key. */
async function smsSignIn(t, source, keyAccepted = true) {
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(keyAccepted ? { status: true, data: { firstName: "דנה" } } : { status: false, errorDescription: "אימות נכשל" })));
  await source.login({ id: "18" }, async () => ({ api: async () => ({ status: true, data: {} }), close: async () => {} }));
  return source.finishLogin({ code: "1234" });
}

test("picture: signing out deletes it with the key, and a picture that cannot be deleted stops nothing", async (t) => {
  const dir = tempData(t);
  const picture = path.join(dir, "pic-login.png");
  const key = path.join(dir, "pic.json");
  const source = nofshonit();
  const errors = t.mock.method(console, "error", () => {});

  for (const file of [picture, `${picture}.tmp`, key]) loose(file, "{}");
  source.logout();
  assert.deepEqual(fs.readdirSync(dir), []);
  source.logout();
  assert.equal(errors.mock.callCount(), 0, "nothing to delete is no failure");

  fs.mkdirSync(picture);
  loose(key, "{}");
  source.logout();
  assert.equal(fs.existsSync(key), false);
  assert.equal(errors.mock.callCount(), 1);
});

test("picture: a successful SMS sign-in deletes it, a refused key keeps it", async (t) => {
  const picture = path.join(tempData(t), "pic-login.png");
  const source = nofshonit();
  loose(picture);
  await assert.rejects(smsSignIn(t, source, false), /לא קיבל את המפתח/);
  assert.equal(fs.existsSync(picture), true);
  assert.deepEqual(await smsSignIn(t, source), { who: "דנה" });
  assert.equal(fs.existsSync(picture), false);
});

test("picture: a picture that cannot be deleted does not stop the sign-in", async (t) => {
  const dir = tempData(t);
  fs.mkdirSync(path.join(dir, "pic-login.png"));
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await smsSignIn(t, nofshonit()), { who: "דנה" });
  assert.equal(fs.existsSync(path.join(dir, "pic.json")), true);
});

const age = (file, days) => {
  const when = new Date(Date.now() - days * 86_400_000);
  fs.utimesSync(file, when, when);
};

test("picture: at start an old one and a temporary file go, a newer one becomes private, another club's stays", (t) => {
  const dir = tempData(t);
  const picture = path.join(dir, "pic-login.png");
  const other = path.join(dir, "other-login.png");
  loose(other);
  age(other, 8);

  loose(picture);
  age(picture, 6);
  loose(`${picture}.tmp`);
  nofshonit();
  assert.equal(mode(picture), 0o600);
  assert.equal(fs.existsSync(`${picture}.tmp`), false);

  age(picture, 8);
  nofshonit();
  assert.equal(fs.existsSync(picture), false);
  assert.equal(mode(other), 0o644);
});

test("picture: one that cannot be made private is removed at start", (t) => {
  const picture = path.join(tempData(t), "pic-login.png");
  loose(picture);
  t.mock.method(fs, "chmodSync", () => {
    throw Object.assign(new Error("not permitted"), { code: "EPERM" });
  });
  nofshonit();
  assert.equal(fs.existsSync(picture), false);
});

test("picture: a running server removes it after 7 days", (t) => {
  const picture = path.join(tempData(t), "pic-login.png");
  loose(picture);
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
  nofshonit();
  t.mock.timers.tick(6 * 86_400_000);
  assert.equal(fs.existsSync(picture), true);
  t.mock.timers.tick(86_400_000 + 3_600_000);
  assert.equal(fs.existsSync(picture), false);
});
