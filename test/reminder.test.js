import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { reminderConfig, remindOnce, startReminder } from "../src/reminder.js";

const TOKEN = "123456:SECRET-bot_token";
const CONFIG = { token: TOKEN, chatId: "-100200", days: [3, 14], hour: 9 };
// 12:00 in Israel, in winter.
const at = (date, time = "10:00") => new Date(`${date}T${time}:00Z`);
const DAY1 = "2026-12-24";
const plus = (n) => new Date(Date.parse(DAY1) + n * 86_400_000).toISOString().slice(0, 10);

function setup(t) {
  const before = process.env.DATA_DIR;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "reminder-test-"));
  const dir = process.env.DATA_DIR;
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (before === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = before;
  });
  const logs = [];
  for (const method of ["log", "error", "warn"]) t.mock.method(console, method, (...args) => logs.push(args.join(" ")));
  const sent = [];
  const telegram = { answer: () => new Response('{"ok":true}') };
  const fetch = async (url, init) => {
    sent.push({ url, ...JSON.parse(init.body) });
    return telegram.answer(url);
  };
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, "reminder.json"), "utf8"));
  const run = (sources, day = DAY1, options = {}) => remindOnce(CONFIG, { sources, now: at(day), fetch, ...options });
  return { dir, logs, sent, telegram, fetch, state, run };
}

function fakeClub(id, name, rows = [], status = { ready: true }) {
  const club = {
    id,
    name,
    rows,
    asked: 0,
    status: () => club.state,
    state: status,
    vouchers: async () => {
      club.asked++;
      if (club.fail) throw new Error(club.fail);
      return club.rows.map((r) => ({ source: name, status: "issued", quantity: 1, ...r }));
    },
  };
  return club;
}

const voucher = (item, days, more) => ({ item, valid_until: plus(days), order: item, ordered: "2026-01-01", ...more });

test("the reminder is off without both a token and a chat id; wrong settings are named, never printed", (t) => {
  const { logs, sent } = setup(t);
  assert.equal(reminderConfig({}), null);
  assert.equal(reminderConfig({ TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "" }), null);
  assert.equal(logs.length, 0);
  assert.equal(reminderConfig({ TELEGRAM_BOT_TOKEN: TOKEN }), null);
  assert.equal(reminderConfig({ TELEGRAM_CHAT_ID: "5" }), null);
  assert.equal(reminderConfig({ TELEGRAM_BOT_TOKEN: "not/a token", TELEGRAM_CHAT_ID: "5" }), null);
  assert.equal(logs.length, 3);
  assert.doesNotMatch(logs.join("\n"), /SECRET|not\/a token/);

  const on = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "5" };
  assert.deepEqual(reminderConfig(on), { token: TOKEN, chatId: "5", days: [3, 14], hour: 9 });
  assert.deepEqual(reminderConfig({ ...on, CLUBS_REMINDER_DAYS: "30, 0,7,30", CLUBS_REMINDER_HOUR: "0" }), { token: TOKEN, chatId: "5", days: [0, 7, 30], hour: 0 });
  for (const [days, hour] of [["", ""], ["14,soon", "24"], ["400", "-1"], ["3,", "9.5"]]) {
    assert.deepEqual(reminderConfig({ ...on, CLUBS_REMINDER_DAYS: days, CLUBS_REMINDER_HOUR: hour }), { token: TOKEN, chatId: "5", days: [3, 14], hour: 9 }, `${days} ${hour}`);
  }

  const env = process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_BOT_TOKEN;
  t.after(() => env !== undefined && (process.env.TELEGRAM_BOT_TOKEN = env));
  const timers = t.mock.method(globalThis, "setTimeout");
  const club = fakeClub("a", "א", [voucher("x", 1)]);
  startReminder([club]);
  assert.equal(timers.mock.callCount(), 0);
  assert.equal(club.asked, 0);
  assert.equal(sent.length, 0);
});

test("clubs are asked from the hour, Israel time, and once a day, across restarts", async (t) => {
  const { run, fetch, sent } = setup(t);
  const club = fakeClub("a", "א", [voucher("x", 400)]);
  const ask = (now) => remindOnce(CONFIG, { sources: [club], now: new Date(now), fetch });

  await ask("2026-12-24T06:59:00Z"); // 08:59, winter
  await ask("2026-12-23T22:30:00Z"); // 00:30 on the 24th
  assert.equal(club.asked, 0);
  await ask("2026-12-24T07:00:00Z");
  await ask("2026-12-24T15:00:00Z");
  await run([club]); // the state is read from disk every time, as after a restart
  assert.equal(club.asked, 1);

  await ask("2027-07-01T05:59:00Z"); // 08:59, summer
  assert.equal(club.asked, 1);
  await ask("2027-07-01T06:00:00Z");
  assert.equal(club.asked, 2);
  assert.equal(sent.length, 0, "nothing due, nothing sent");
});

test("each voucher is announced once per threshold", async (t) => {
  const { run, sent } = setup(t);
  const club = fakeClub("a", "א", [voucher("two weeks", 14), voucher("close", 2), voucher("today", 0), voucher("past", -1), voucher("far", 40)]);
  const days = async (day) => {
    const before = sent.length;
    await run([club], plus(day));
    return sent.slice(before).map((m) => m.text);
  };

  const [first] = await days(0);
  assert.deepEqual([...first.matchAll(/• א · (.+?) ·/g)].map((m) => m[1]), ["today", "close", "two weeks"]);
  assert.deepEqual(await days(1), []);
  assert.deepEqual(await days(10), [], "4 days left is still the 14 threshold");
  const [again] = await days(11);
  assert.match(again, /two weeks/);
  assert.doesNotMatch(again, /close|today|far/);
  assert.deepEqual(await days(12), []);
});

test("one message, soonest first, with club, title, quantity, worth and date", async (t) => {
  const { run, sent } = setup(t);
  const card = { item: "תו קנייה", valid_until: plus(14), order: 7, ordered: "2026-01-01", balance: 60, value: 100 };
  const first = fakeClub("a", "בהצדעה", [voucher("שופרסל · 100 ₪", 12, { value: 100, code: "AAAA1111" }), voucher("שופרסל · 100 ₪", 12, { value: 100, code: "BBBB2222" })]);
  const second = fakeClub("b", "שלך", [card, voucher("כרטיס", 20, { event_date: plus(1) })]);
  await run([first, second]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.equal(sent[0].chat_id, "-100200");
  assert.equal(sent[0].text, "תזכורת: עומדים לפוג\n\n• שלך · כרטיס · ×1 · 25/12/2026\n• בהצדעה · שופרסל · 100 ₪ · ×2 · שווי 100 ₪ · 05/01/2027\n• שלך · תו קנייה · ×1 · נותר 60 ₪ · 07/01/2027");
});

test("no code, CVV, link, account, ID or token reaches the message, the logs or the state", async (t) => {
  const { run, sent, logs, dir, telegram } = setup(t);
  const secrets = { code: "CODE-99-XYZ", cvv: "CVV-4731", link: "https://club.example/LINK-SECRET", account: "ACCOUNT-NAME" };
  const club = fakeClub("a", "א", [voucher("שובר CODE-99-XYZ של 123456789", 2, secrets)]);
  const broken = fakeClub("b", "ב");
  broken.fail = "Signup request rejected, memberId: 987654321";
  await run([club, broken]);
  telegram.answer = (url) => {
    throw new Error(`could not reach ${url}`);
  };
  club.rows = [voucher("other", 2, secrets)];
  await run([club, broken], plus(1));

  assert.equal(sent.length, 2);
  const seen = [...sent.map((m) => m.text), ...logs, fs.readFileSync(path.join(dir, "reminder.json"), "utf8")].join("\n");
  for (const secret of [...Object.values(secrets), "123456789", "987654321", "SECRET-bot"]) assert.ok(!seen.includes(secret), secret);
  assert.match(sent[0].text, /שובר … של …/);
});

test("a rejecting, a hanging and a partly failing club are named and stop no other", async (t) => {
  const { run, sent } = setup(t);
  const fine = fakeClub("a", "תקין", [voucher("good", 2)]);
  const rejects = fakeClub("b", "שבור");
  rejects.fail = "down";
  const hangs = fakeClub("c", "תקוע");
  hangs.vouchers = () => new Promise(() => {});
  const partly = fakeClub("d", "חלקי", [{ item: "no details", order: 1, error: "refused" }, voucher("healthy", 3)]);
  await run([fine, rejects, hangs, partly], DAY1, { timeoutMs: 20 });
  assert.match(sent[0].text, /good[\s\S]*healthy/);
  assert.doesNotMatch(sent[0].text, /no details/);
  assert.match(sent[0].text, /לא ניתן היה לבדוק את: שבור, תקוע, חלקי$/);
});

test("a failing club is named at most once a week, and only one the user has used", async (t) => {
  const { run, sent } = setup(t);
  const never = fakeClub("never", "מעולם", [], { ready: false });
  never.fail = "not signed in";
  const once = fakeClub("once", "פעם", []);
  const refused = fakeClub("refused", "נדחה", [], { ready: false, login_failed: "no" });
  refused.fail = "login failed";
  await run([never, once]);
  assert.equal(sent.length, 0);

  once.fail = "not signed in";
  once.state = { ready: false };
  const named = [];
  for (let day = 1; day <= 8; day++) {
    const before = sent.length;
    await run([never, once], plus(day));
    if (sent.length > before) named.push([day, sent.at(-1).text]);
  }
  assert.deepEqual(named, [[1, "לא ניתן היה לבדוק את: פעם"], [8, "לא ניתן היה לבדוק את: פעם"]]);
  await run([refused], plus(9));
  assert.equal(sent.at(-1).text, "לא ניתן היה לבדוק את: נדחה");
});

test("a message Telegram doesn't take marks nothing, waits for tomorrow and logs no token", async (t) => {
  const { run, sent, telegram, state, logs } = setup(t);
  const club = fakeClub("a", "א", [voucher("x", 10)]);
  const broken = fakeClub("b", "ב");
  broken.fail = "down";
  const answers = [
    () => new Response('{"ok":false}', { status: 401 }),
    () => new Response("SECRET-bot", { status: 500 }),
    () => new Response('{"ok":false}'),
    (url) => {
      throw new DOMException(`timed out: ${url}`, "TimeoutError");
    },
  ];
  for (const [day, answer] of answers.entries()) {
    telegram.answer = answer;
    await run([club, broken], plus(day));
    await run([club, broken], plus(day));
    assert.equal(sent.length, day + 1, "no second try the same day");
    assert.deepEqual(state().announced, {});
    assert.equal(state().clubs.b.told, undefined);
  }
  assert.doesNotMatch(logs.join("\n"), /SECRET|api\.telegram/);
  telegram.answer = () => new Response('{"ok":true}');
  await run([club, broken], plus(answers.length));
  assert.match(sent.at(-1).text, /• א · x/);
  assert.equal(Object.keys(state().announced).length, 1);
  assert.equal(state().clubs.b.told, plus(answers.length));
});

test("a corrupt state file starts over; a state that can't be read or written asks no club", async (t) => {
  const { run, sent, dir, state } = setup(t);
  const club = fakeClub("a", "א", [voucher("x", 2)]);
  const stateFile = path.join(dir, "reminder.json");
  for (const [i, junk] of ["{not json", "null", '{"announced":null,"clubs":[]}'].entries()) {
    fs.writeFileSync(stateFile, junk);
    await run([club]);
    assert.equal(sent.length, i + 1);
    assert.equal(state().checked, DAY1);
  }
  assert.equal(fs.statSync(stateFile).mode & 0o777, 0o600);

  // A directory where the temp file goes: the write fails, for root too.
  fs.rmSync(stateFile);
  fs.mkdirSync(`${stateFile}.tmp`);
  await run([club]);
  fs.rmdirSync(`${stateFile}.tmp`);
  fs.mkdirSync(stateFile);
  await run([club]);
  assert.equal(club.asked, 3);
  assert.equal(sent.length, 3);
});

test("a long list stays within Telegram's limit and the rest goes out the next day", async (t) => {
  const { run, sent } = setup(t);
  const club = fakeClub("a", "א", Array.from({ length: 150 }, (_, i) => voucher(`voucher number ${i}.`, 10)));
  for (let day = 0; day < 4; day++) await run([club], plus(day));
  assert.ok(sent.length > 1 && sent.every((m) => m.text.length < 4096));
  assert.match(sent[0].text, /ועוד \d+ בתזכורת הבאה$/);
  const listed = sent.flatMap((m) => [...m.text.matchAll(/voucher number (\d+)\./g)].map((x) => x[1]));
  assert.equal(listed.length, 150);
  assert.equal(new Set(listed).size, 150);
});
