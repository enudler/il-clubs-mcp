// Nofshonit's club platform (בהצדעה, ביחד בשבילך): JSON API with an OrganizationId header, cookie session.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { inSections } from "../deals.js";
import { faceValue, israelDate, relevance, shekels } from "../rank.js";
import { openPage } from "../browser.js";
import { badAnswer, refused, smsLogin } from "./smsLogin.js";

const SESSION_MS = 15 * 60 * 1000;
const DETAILED_RESULTS = 5;
const SEARCH_TOP = 20;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const LOGIN_COOL_OFF_MS = 60 * 60 * 1000;
const HISTORY_MS = 10 * 60 * 1000;
// The screenshot of a failed sign-in is kept this long.
const PICTURE_MS = 7 * 86_400_000;
// A search waits this long for the order history behind the quota, then answers without it; the history still fills the cache.
const QUOTA_WAIT_MS = 4000;
const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms, null).unref())]);
const CONSUMER_PRODUCT = 26;

const REASONS = {
  ThisIsNotMaxCard: "הכרטיס השמור אינו כרטיס המועדון, ולכרטיס רגיל המחיר גבוה יותר. לא שולם; אפשר לשלם במחיר החדש באתר.",
  חסום: "הקוד המהיר נחסם אחרי ניסיונות שגויים. לא שולם; צריך להגדיר קוד חדש באתר.",
};

const plain = (html) => String(html ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

// The club writes a missing date as 0001-01-01 or 1900-01-01, and dates physical goods 2030-01-01.
const day = (date) => (date && !/^(0001|1900|2030-01-01)/.test(String(date)) ? String(date).slice(0, 10) : undefined);
const digits = (value) => String(value ?? "").replace(/\D/g, "");
// "Implemented" means issued, not used: unused vouchers valid for years say it too.
const STATUS = { Implemented: "issued", NotImplemented: "pending", Expired: "expired" };
const HOTEL = 111;

/** A booking's check-in is the club's expiry date; its check-out only the variant name says ("25-26/12"). */
function stay(text, checkIn) {
  const m = String(text ?? "").match(/\d{1,2}-(\d{1,2})\/(\d{1,2})/);
  if (!m || !checkIn) return { check_in: checkIn };
  const out = (year) => `${year}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const year = Number(checkIn.slice(0, 4));
  return { check_in: checkIn, check_out: out(year) > checkIn ? out(year) : out(year + 1) };
}

/**
 * How many of each variant the member bought this calendar month (Israel time), cancelled orders included: the club
 * counts them per variant and calendar month.
 */
function boughtThisMonth(history) {
  const month = israelDate().slice(0, 7);
  const counts = new Map();
  for (const o of history) if (String(o.orderDate).startsWith(month)) counts.set(o.variantBarCode, (counts.get(o.variantBarCode) ?? 0) + (o.quantity ?? 1));
  return counts;
}

function limits(v) {
  const until = day(v.expireDate) ?? day(v.endDate);
  return [
    v.monthlyLimit > 0 && `${v.monthlyLimit} per month`,
    v.yearlyLimit > 0 && `${v.yearlyLimit} per year`,
    v.stock != null && `${v.stock} in stock`,
    until && `valid until ${until}`,
  ].filter(Boolean).join(" · ");
}

/**
 * getCart answers one row per variant ({ categoryId, categoryName, quantity, variant }); event rows carry tickets
 * instead of a variant. Tickets (seats) and shipped products are paid on the site. line_id is the offer_id.
 */
export function cartLines(rows, sourceId = "") {
  return (rows ?? [])
    .filter((r) => r.quantity || !r.variant)
    .map((r) => {
      const v = r.variant;
      const onSite = !v ? "tickets" : v.businessSubTypeId === CONSUMER_PRODUCT ? "shipped" : null;
      return {
        line_id: [sourceId, r.categoryId, v?.barCode].filter((x) => x != null && x !== "").join(":"),
        item: [plain(r.categoryName), plain(v?.name)].filter(Boolean).join(" · "),
        qty: r.quantity,
        pay: v ? r.quantity * Number(v.price) : null,
        ...(onSite && { pay_on_site: onSite }),
      };
    });
}

/** The whole cart gets paid, so paying needs every line to be one this server can pay. */
export function readCart(rows, sourceId) {
  const lines = cartLines(rows, sourceId);
  const onSite = lines.find((l) => l.pay_on_site);
  if (onSite) throw refused(onSite.pay_on_site === "tickets" ? "בעגלה יש כרטיסים להופעה או פריט לא מוכר; את אלה משלמים באתר." : "בעגלה יש מוצר שנשלח הביתה; את זה משלמים באתר.");
  if (!lines.length) throw refused("העגלה ריקה.");
  const total = lines.reduce((sum, l) => sum + l.pay, 0);
  return { lines, total, cartKey: JSON.stringify(lines.map((l) => [l.line_id, l.qty, l.pay]).sort()) };
}

export function club({ id, name, site: SITE, api: API, organizationId: ORGANIZATION_ID, openPage: open = openPage }) {
  const cookies = new Map();
  let loggedInAt = 0;
  let logins = 0;
  let loginFailed = null;
  let loggingIn = null;
  let who = null;
  let creds;
  let purchases = null;

  const credsFile = () => path.join(process.env.DATA_DIR || "data", `${id}.json`);
  const pictureFile = () => path.join(process.env.DATA_DIR || "data", `${id}-login.png`);

  /** Deletes a file if it can; a failure is logged and breaks nothing. */
  function discard(file) {
    try {
      fs.rmSync(file, { force: true });
    } catch (e) {
      console.error(`login ${id}: cannot delete ${path.basename(file)} (${e.code})`);
    }
  }

  function dropPicture() {
    discard(pictureFile());
    discard(`${pictureFile()}.tmp`);
  }

  /** Removes a picture that is too old; one that stays is made private, or removed when that fails. */
  function tidyPicture() {
    const file = pictureFile();
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || Date.now() - stat.mtimeMs > PICTURE_MS) return discard(file);
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        discard(file);
      }
    } catch (e) {
      if (e.code !== "ENOENT") console.error(`login ${id}: cannot check the screenshot (${e.code})`);
    }
  }
  // At start, and then hourly. A temporary file at start is left from a crash between writing and renaming it.
  discard(`${pictureFile()}.tmp`);
  tidyPicture();
  setInterval(tidyPicture, 60 * 60 * 1000).unref();

  function savedCreds() {
    if (creds === undefined) {
      try {
        creds = JSON.parse(fs.readFileSync(credsFile(), "utf8"));
      } catch {
        creds = null;
      }
    }
    return creds;
  }

  const configured = () => Boolean(savedCreds());

  async function call(method, apiPath, body, { timeoutMs = 30_000, native = false, retry = apiPath !== "/users/authenticate" } = {}) {
    const loginsBefore = logins;
    const res = await fetch(`${API}${apiPath}`, {
      method,
      headers: {
        "User-Agent": UA,
        Accept: "application/json",
        OrganizationId: ORGANIZATION_ID,
        native: String(native),
        Origin: SITE,
        Referer: `${SITE}/`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
    }
    // The club can end a session early (a sign-in elsewhere): the key signs in again, once for all the calls that hit it.
    if (res.status === 401 && retry) {
      await res.body?.cancel();
      if (logins === loginsBefore) loggedInAt = 0;
      await session();
      return call(method, apiPath, body, { timeoutMs, native, retry: false });
    }
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw badAnswer(name, res.status, text);
    }
    return dataOf(json);
  }


  function dataOf(json) {
    if (json?.status === false) throw refused(`${name}: ${REASONS[json.errorDescription] ?? json.errorDescription ?? json.errorTitle ?? "request refused"}`);
    return json?.data;
  }

  function save(details) {
    fs.mkdirSync(path.dirname(credsFile()), { recursive: true });
    fs.writeFileSync(credsFile(), JSON.stringify(details), { mode: 0o600 });
    fs.chmodSync(credsFile(), 0o600);
    creds = details;
  }

  // Members sign in by SMS, behind Google's invisible captcha, which runs only on the club's own site. So the server
  // signs in once in a real browser (you type the SMS code on the login page), then registers a key of its own the way
  // the phone app's Face ID does (react-native-biometrics: RSA-2048, each login signs the unix time) and signs in with
  // that from then on. The club keeps one key per member, so this turns off the phone app's Face ID, and turning
  // Face ID back on there turns off the server's key.
  function signIn({ id: memberId, key }) {
    const now = String(Math.round(Date.now() / 1000));
    const signature = crypto.sign("sha256", Buffer.from(now), key).toString("base64");
    const body = { PrivateBiometricToken: signature, PaylodBiometricToken: Buffer.from(now).toString("base64"), Id: memberId, LoginType: 8, confirmPrivacyPolicy: null };
    return call("POST", "/users/authenticate", body, { native: true });
  }

  async function authenticate(details) {
    cookies.clear();
    loggedInAt = 0;
    const user = await signIn(details);
    loggedInAt = Date.now();
    logins++;
    loginFailed = null;
    purchases = null;
    who = user?.firstName ?? null;
  }

  async function session() {
    if (!configured()) throw Object.assign(new Error(`${name}: not signed in. Give the user login_url from the status tool.`), { kind: "signed_out" });
    if (Date.now() - loggedInAt < SESSION_MS) return;
    // A refused key retried on every search could get the account locked, so a failed login waits an hour.
    if (loginFailed && Date.now() - loginFailed.at < LOGIN_COOL_OFF_MS) {
      const message = `${name} login failed (${loginFailed.reason}); not retrying until ${new Date(loginFailed.at + LOGIN_COOL_OFF_MS).toISOString()}. The check button on the login page retries now.`;
      throw Object.assign(new Error(message), { kind: loginFailed.kind });
    }
    loggingIn ??= authenticate(savedCreds())
      .catch((e) => {
        e.kind ??= e.refused ? "expired" : "error";
        loginFailed = { at: Date.now(), reason: e.message, kind: e.kind };
        throw e;
      })
      .finally(() => (loggingIn = null));
    return loggingIn;
  }

  /** Opens the club's login page in Chromium, submits the ID and waits for the club to send the SMS. */
  async function requestCode(memberId) {
    const { browser, page } = await open(`${SITE}/login`);
    const trail = [];
    try {
      const input = page.locator("input#loginIdWithShortCode:visible, #loginIdWithShortCode input:visible").first();
      // The site's captcha component can only run once Google's script has rendered its widget; sent earlier, the
      // site shows "general error" and sends no SMS.
      await page.locator('iframe[src*="recaptcha/"][src*="/anchor"]').first().waitFor({ state: "attached", timeout: 30_000 });
      await page.waitForTimeout(1500);
      await input.pressSequentially(memberId, { delay: 80, timeout: 30_000 });
      // What the page does after the ID goes in, without query strings (they carry the ID), for the log if no SMS goes out.
      const where = (u) => { const { host, pathname } = new URL(u); return host + pathname; };
      page.on("response", (r) => ["xhr", "fetch"].includes(r.request().resourceType()) && trail.push(`${r.request().method()} ${where(r.url())} ${r.status()}`));
      page.on("requestfailed", (r) => trail.push(`failed ${r.method()} ${where(r.url())} ${r.failure()?.errorText}`));
      page.on("console", (m) => m.type() === "error" && trail.push(`console: ${m.text().slice(0, 160)}`));
      const sent = page.waitForResponse((r) => /loginbysms/i.test(r.url()), { timeout: 45_000 });
      await input.press("Enter");
      const answer = await sent;
      const text = await answer.text();
      try {
        dataOf(JSON.parse(text));
      } catch (e) {
        if (e.refused) throw e;
        // The club echoes the ID back ("Signup request rejected, memberId: …" for an ID that isn't a member).
        const said = text.slice(0, 200).replace(/\d{5,}/g, "…");
        console.error(`login ${id}: loginBySms answered HTTP ${answer.status()} without JSON: ${said}`);
        throw refused(`${name}: ${said}`);
      }
      return {
        api: async (apiPath, { method = "GET", body, native = false } = {}) => {
          const { status, text } = await page.evaluate(
            async ([url, init]) => {
              const r = await fetch(url, init);
              return { status: r.status, text: await r.text() };
            },
            [`${API}${apiPath}`, { method, credentials: "include", headers: { OrganizationId: ORGANIZATION_ID, native: String(native), ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body) }],
          );
          const step = apiPath.split("?")[0];
          // The app ignores the body of some answers (UpdateBiometricToken), and the club sends some of them empty.
          if (!text && status >= 200 && status < 300) return { status: true, data: null };
          try {
            return JSON.parse(text);
          } catch {
            throw new Error(`${step} answered HTTP ${status} ${text ? "without JSON" : "empty"}`);
          }
        },
        close: () => browser.close(),
      };
    } catch (e) {
      const why = e.name === "TimeoutError" ? await whyNoCode(page, memberId) : null;
      await browser.close();
      if (why) {
        console.error(`login ${id}: no SMS (${why}) after the ID: ${trail.join(" | ") || "no requests"}`);
        throw refused(`${name}: לא נשלח קוד. ${why}`);
      }
      throw e;
    }
  }

  /**
   * Keeps a screenshot of the club's page from the last failed attempt in the data volume, for debugging, readable by
   * this user only, with the input boxes and the text showing the ID covered. Never throws.
   */
  async function savePicture(page, memberId) {
    const file = pictureFile();
    const tmp = `${file}.tmp`;
    try {
      // The page may show the ID without its leading zeros.
      const typed = memberId.replace(/^0+/, "") || memberId;
      // No `path`: Playwright would write the file with default rights.
      const image = await page.screenshot({ mask: [page.locator("input"), page.getByText(typed)] });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.rmSync(tmp, { force: true }); // a leftover would keep its old rights
      fs.writeFileSync(tmp, image, { mode: 0o600, flag: "wx" });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, file); // also replaces an old, readable picture
    } catch (e) {
      discard(tmp);
      // Not e.message: it could echo what is on the page.
      console.error(`login ${id}: no screenshot (${e.code ?? e.name})`);
    }
  }

  async function whyNoCode(page, memberId) {
    await savePicture(page, memberId);
    if (await page.locator('iframe[src*="recaptcha/api2/bframe"]').first().isVisible().catch(() => false)) return "הבדיקה של גוגל ביקשה פאזל.";
    const texts = await page.locator('[class*="error"]:visible, [role="dialog"]:visible, [class*="modal"]:visible, [class*="alert"]:visible').allInnerTexts().catch(() => []);
    const shown = [...new Set(texts.map((t) => t.trim()).filter(Boolean))].join(" · ");
    return shown ? `האתר כתב: ${shown}` : "האתר לא הראה שגיאה.";
  }

  const loginFields = [{ name: "id", label: "תעודת זהות", type: "text", autocomplete: "username", inputmode: "numeric", pattern: "\\d{5,9}" }];

  /** Checks the SMS code in the same browser, registers the server's key, and saves it (mode 600) only if a login with it works. */
  const { pendingLogin, login, finishLogin, end: endPending } = smsLogin({
    open: requestCode,
    check: async (step, code) => dataOf(await step.api(`/users/validateLoginBySms?code=${encodeURIComponent(code)}&memberId=${encodeURIComponent(step.id)}`)),
    complete: async (step, user) => {
      const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      // memberId: the app sends its User.id, which it never fills, so the club takes the member from the session.
      const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
      dataOf(await step.api("/users/UpdateBiometricToken", { method: "POST", body: { memberId: "", publicKey: spki }, native: true }));
      // The app signs in with the ID number the club returns, not what was typed (e.g. leading zeros).
      const details = { id: user?.identityNumber ?? step.id, key: privateKey.export({ type: "pkcs8", format: "pem" }) };
      try {
        await authenticate(details);
      } catch (e) {
        throw refused(`הקוד התקבל, אבל המועדון לא קיבל את המפתח של השרת (${e.message}). לא נשמר דבר.`);
      }
      save(details);
      dropPicture();
      return { who };
    },
  });

  /** Forces a fresh login now, ignoring the cached session and the cool-off. */
  async function check() {
    if (!configured()) throw Object.assign(new Error("לא מחובר."), { refused: true });
    try {
      await authenticate(savedCreds());
    } catch (e) {
      loginFailed = { at: Date.now(), reason: e.message };
      throw e;
    }
    return { who };
  }

  function logout() {
    dropPicture();
    purchases = null;
    fs.rmSync(credsFile(), { force: true });
    creds = undefined;
    endPending();
    cookies.clear();
    loggedInAt = 0;
    loginFailed = null;
    who = null;
  }



  // purchaseHistory takes the club ~6 s for a year (from 2018, ~40 s), so searches reuse it for 10 minutes; paying or signing in clears it.
  function history() {
    if (!purchases || Date.now() - purchases.at > HISTORY_MS) {
      const when = (ms) => new Date(ms).toISOString().slice(0, 19);
      // The club reads these as Israel time; "to" is tomorrow so today's orders aren't cut off by the UTC offset.
      const body = { FromDate: when(Date.now() - 365 * 86_400_000), ToDate: when(Date.now() + 86_400_000), BenefitStatusId: null };
      const rows = call("POST", "/purchases/purchaseHistory", body, { timeoutMs: 60_000 }).then((h) => h?.variants ?? []);
      purchases = { at: Date.now(), rows };
      rows.catch(() => purchases?.rows === rows && (purchases = null));
    }
    return purchases.rows;
  }

  function offersFromCategory(c, bought) {
    const base = { source: name, account: who, title: plain(c.categoryName), details: plain(c.shortDescription || c.discountTitle), url: `${SITE}/category/productPage/${c.categoryId}` };
    const variants = (c.variants ?? []).filter((v) => !v.isEmpty);
    if (!variants.length) {
      const prices = (c.prices ?? []).map((p) => Number(typeof p === "object" ? p?.price : p)).filter(Number.isFinite);
      // Search results say "החל מ-38 ₪"; events say their dates there instead.
      const stated = /₪/.test(c.description ?? "") ? shekels(c.description) : null;
      return [{ ...base, offer_id: `${id}:${c.categoryId}`, pay: prices.length ? Math.min(...prices) : stated, gets: null }];
    }
    return variants.map((v) => {
      // A gift card's value, or else the regular box-office price (kupaPrice).
      const value = Number(v.giftCardValue) || Number(v.kupaPrice);
      return {
        ...base,
        offer_id: `${id}:${c.categoryId}:${v.barCode}`,
        title: `${base.title} · ${plain(v.name)}`,
        pay: Number(v.price) || null,
        gets: value > (Number(v.price) || 0) ? value : null,
        limits: limits(v),
        offer_expires: day(v.expireDate) ?? day(v.endDate),
        ...(bought && v.monthlyLimit > 0 && quota(v.monthlyLimit, bought.get(v.barCode) ?? 0)),
      };
    });
  }

  const quota = (limit, used) => {
    const [year, month] = israelDate().split("-").map(Number);
    const resets_at = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
    return { quota: { limit, used_this_month: used, remaining: Math.max(0, limit - used), resets_at } };
  };

  // GetCategoryById leaves variants null; the product page reads them from GetCategoryProducts.
  const category = (categoryId) => call("GET", `/category/GetCategoryProducts?categoryId=${encodeURIComponent(categoryId)}`);

  function status() {
    if (!configured()) return { ready: false, reason: "not signed in" };
    return {
      ready: !loginFailed,
      signed_in: Date.now() - loggedInAt < SESSION_MS,
      who,
      ...(loginFailed && { login_failed: loginFailed.reason }),
    };
  }

  /** A live check of the session, for the status tool. */
  async function probe() {
    try {
      await session();
      await call("GET", "/users/getCurrentUser");
      return { session: "ok", who };
    } catch (e) {
      return { session: e.kind ?? "error", reason: e.message };
    }
  }

  async function search(need) {
    await session();
    const [answer, bought] = await Promise.all([
      call("GET", `/search/GetSearchData?selectTop=${SEARCH_TOP}&text=${encodeURIComponent(need)}&superCategory=-1&region=`),
      within(history().then(boughtThisMonth, () => null), QUOTA_WAIT_MS),
    ]);
    // No `data` at all is a changed answer; `data: null` may be how this signed-in API says nothing matched.
    if (answer === undefined) throw new Error("unexpected answer (site change)");
    const found = answer ?? [];
    // Only the first few categories get their variants, so the ones named after the query go first.
    const score = (c) => relevance({ title: plain(c.categoryName) }, need);
    found.sort((a, b) => score(b) - score(a));
    const offers = await Promise.all(
      found.map(async (c, i) => {
        const full = i < DETAILED_RESULTS ? await category(c.categoryId).catch(() => null) : null;
        const listed = offersFromCategory({ ...c, ...full }, bought);
        // Without its details a category's variants and limits are not known.
        return full ? listed : listed.map((o) => ({ ...o, limits_loaded: false }));
      }),
    );
    return Object.assign(offers.flat(), found.length >= SEARCH_TOP && { cut: `first ${SEARCH_TOP} results; there may be more` });
  }

  /** The club's home page: themed sections ("מבצעי החודש- חדש על המדף") of categories, one offer each from its lowest price. */
  async function deals() {
    await session();
    const home = await call("GET", "/home/getCategorySliderTagsAndCommercial?selectTop=30&skipTags=0&location=");
    return inSections(
      (home?.categoriesByTopTag ?? []).map((tag) => [
        plain(tag.tagName),
        (tag.tagCategoryInfo ?? []).filter((i) => i.categories).map(({ categories: c }) => offersFromCategory({ ...c, variants: null })[0]),
      ]),
    );
  }

  async function cart() {
    await session();
    const lines = cartLines(await call("GET", "/shoppingBasket/getCart"), id);
    return { source: name, account: who, lines, total: lines.reduce((sum, l) => sum + (l.pay ?? 0), 0) };
  }

  // The site's own calls: remove drops a variant, update sets its quantity, removeByCategory drops an event's tickets.
  function drop(line, qty) {
    const [, categoryId, barCode] = line.line_id.split(":");
    if (!barCode) return call("POST", `/shoppingBasket/removeByCategory?categoryNumber=${encodeURIComponent(categoryId)}`, {});
    if (qty && qty < line.qty) return call("POST", "/shoppingBasket/update", { barCode, quantity: line.qty - qty });
    return call("POST", `/shoppingBasket/remove?barcode=${encodeURIComponent(barCode)}`, {});
  }

  async function removeFromCart(lineId, qty) {
    const { lines } = await cart();
    const matching = lines.filter((l) => l.line_id === lineId || l.line_id.startsWith(`${lineId}:`));
    if (matching.length !== 1) throw refused(matching.length ? `${name}: ${lineId} matches several cart lines; give a line_id from get_cart.` : `${name}: ${lineId} is not in the cart.`);
    await drop(matching[0], qty);
    return cart();
  }

  /** Tickets and shipped goods stay: they hold seats or an address picked on the site, so they go only by their line_id. */
  async function clearCart() {
    const removed = (await cart()).lines.filter((l) => !l.pay_on_site);
    for (const l of removed) await drop(l);
    return { ...(await cart()), removed };
  }

  /** With `only`, the rest of the cart goes first, so the pay link covers this item alone. */
  async function addToCart(offerId, qty, { only = false } = {}) {
    const [, categoryId, variantId] = offerId.split(":");
    await session();
    const c = await category(categoryId);
    const variants = (c.variants ?? []).filter((v) => !v.isEmpty);
    const variant = variants.find((v) => v.barCode === variantId) ?? (variants.length === 1 ? variants[0] : null);
    if (!variant) {
      return { added: false, choose_one_of: offersFromCategory(c) };
    }
    const lineId = `${id}:${c.categoryId}:${variant.barCode}`;
    let removed = [];
    if (only) {
      const { lines } = await cart();
      const onSite = lines.find((l) => l.pay_on_site);
      if (onSite) throw refused(`${name}: the cart holds ${onSite.item}, which is paid on the site. Remove it with remove_from_cart (${onSite.line_id}) or pay on the site; nothing was changed.`);
      for (const l of lines) await drop(l);
      removed = lines.filter((l) => l.line_id !== lineId);
    }
    try {
      await call("POST", "/shoppingBasket/add", {
        categoryNumber: String(c.categoryId),
        categoryName: plain(c.categoryName),
        variants: [{ ...variant, quantity: qty }],
      });
    } catch (e) {
      if (removed.length) e.message += ` The cart's other lines were already removed: ${removed.map((l) => `${l.item} × ${l.qty}`).join(", ")}.`;
      throw e;
    }
    const now = await cart();
    if (only && !(now.lines.length === 1 && now.lines[0].line_id === lineId && now.lines[0].qty === qty)) {
      throw new Error(`${name}: the cart did not end up as this item alone (${now.lines.map((l) => `${l.item} × ${l.qty}`).join(", ")}); no pay link. Check it with get_cart.`);
    }
    const pay = Number(variant.price) * qty;
    const value = Number(variant.giftCardValue) * qty;
    return {
      added: true,
      line_id: lineId,
      item: `${plain(c.categoryName)} · ${plain(variant.name)} × ${qty}`,
      pay,
      gets: value > (pay || 0) ? value : null,
      limits: limits(variant),
      pay_here: `${SITE}/cart`,
      ...(removed.length && { removed_from_cart: removed.map(({ line_id, item, qty: n }) => ({ line_id, item, qty: n })) }),
      cart: now,
      cart_had_other_items: now.lines.some((l) => l.line_id !== lineId),
    };
  }



  async function preparePayment() {
    await session();
    const [user, cart] = await Promise.all([call("GET", "/users/getCurrentUser"), call("GET", "/shoppingBasket/getCart")]);
    if (!user?.hasPinCode) {
      throw new Error(`${name}: there is no quick-pay code on the account yet. Pay once on the site with "save card" ticked and pick a 5-digit code; after that, purchases can go through here.`);
    }
    return { source: id, title: name, code: { label: `הקוד המהיר שלך באתר ${name} (5 ספרות)`, pattern: "\\d{5}" }, ...readCart(cart, id) };
  }

  async function pay(order, code) {
    await session();
    const [user, cart] = await Promise.all([call("GET", "/users/getCurrentUser"), call("GET", "/shoppingBasket/getCart")]);
    if (readCart(cart, id).cartKey !== order.cartKey) {
      throw Object.assign(new Error(`העגלה באתר ${name} השתנתה מאז שנוצר הקישור. לא שולם; צריך לבקש קישור חדש.`), { refused: true });
    }
    const result = await call(
      "POST",
      "/order/purchase",
      {
        // The site's pay form fills the buyer from the profile; the saved card stays behind the quick code.
        firstName: user?.firstName ?? "",
        lastName: user?.lastName ?? "",
        identity: user?.identityNumber ?? "",
        mobile: `${(user?.mobilePhone ?? "").slice(0, 3).trim()}${(user?.mobilePhone ?? "").slice(3, 10).trim()}`,
        email: user?.email ?? "",
        creditCardExpirey: "", creditCard16Digits: "", cvv: "",
        totalPayment: order.total,
        numOfPayments: 1,
        pinCode: code,
        shoppingBasketCart: cart,
        PayWithRegularCard: false,
        eventsGuid: "",
      },
      // A payment is never sent twice.
      { timeoutMs: 90_000, retry: false },
    );
    purchases = null;
    return { note: result?.orderConfirmation ? `אישור הזמנה: ${result.orderConfirmation}. השוברים יופיעו ב"השוברים שלי".` : 'השוברים יופיעו ב"השוברים שלי".' };
  }

  async function vouchers() {
    await session();
    purchases = null;
    const [rows, user] = await Promise.all([history(), call("GET", "/users/getCurrentUser")]);
    const card = digits(user?.cardNumber);
    return rows.map((o) => {
      const item = [plain(o.name), plain(o.variantName)].filter(Boolean).join(" · ");
      const ordered = day(o.orderDate);
      const validUntil = day(o.expiredDate) ?? day(o.endDate);
      const eventDate = String(o.eventDate ?? "").replace(/^(\d{2})-(\d{2})-(\d{4})$/, "$3-$2-$1") || undefined;
      // The club stamps dateOfRedim when it issues the code, minutes after the order; a later stamp is the redemption.
      const redeemed = !eventDate && Date.parse(o.dateOfRedim) - Date.parse(o.orderDate) > 2 * 3_600_000 ? day(o.dateOfRedim) : undefined;
      // Attractions paid at a terminal, and hotel bookings, carry the member's club card number as their "code".
      const memberCard = Boolean(card) && digits(o.dtsRedimCode) === card;
      const type = o.redimTypeId === HOTEL ? "booking" : memberCard ? "member_card_load" : undefined;
      const balance = o.giftCardBalance ?? undefined;
      const status = STATUS[o.benefitStatusName] ?? (/cancel/i.test(o.benefitStatusName) ? "cancelled" : "issued");
      return {
        source: name,
        account: who,
        order: o.orderGuid ?? undefined,
        item,
        quantity: o.quantity,
        paid: o.customerPrice,
        ordered,
        valid_until: validUntil,
        event_date: eventDate,
        value: o.giftCardValue || faceValue(item) || undefined,
        balance,
        balance_known: balance != null,
        type,
        ...(type === "booking" && stay(o.variantName, validUntil)),
        code: memberCard || type === "booking" ? undefined : o.dtsRedimCode || undefined,
        link: o.slink || o.eventsTicketLink || undefined,
        // maxCancelDate is the order date plus 14 days, even for a stay or a show that comes first.
        cancel_by: o.isCancelable ? [day(o.maxCancelDate), eventDate ?? validUntil].filter(Boolean).sort()[0] : undefined,
        // A loaded card or pass stays live after its first use; a code is used once.
        status: redeemed && !type && status === "issued" ? "used" : status,
        club_status: o.benefitStatusName,
        redeemed_on: redeemed,
      };
    });
  }

  /** One row per order: an order's lines share orderGuid, and each line is priced on its own. */
  async function orders(since) {
    const byOrder = new Map();
    for (const v of await vouchers()) {
      if (v.ordered < since) continue;
      const key = v.order ?? `${v.ordered} ${v.item}`;
      const seen = byOrder.get(key);
      if (!seen) byOrder.set(key, { source: name, account: who, order: v.order, ordered: v.ordered, item: v.item, quantity: v.quantity ?? 1, paid: v.paid ?? 0, status: v.status });
      else {
        seen.quantity += v.quantity ?? 1;
        seen.paid += v.paid ?? 0;
        if (!seen.item.includes(v.item)) seen.item += ` + ${v.item}`;
      }
    }
    return [...byOrder.values()];
  }

  return { id, name, loginFields, pendingLogin, login, finishLogin, check, logout, status, probe, search, deals, offersFromCategory, cart, removeFromCart, clearCart, addToCart, preparePayment, pay, vouchers, orders };
}

export const behatsdaa = club({ id: "behatsdaa", name: "בהצדעה", site: "https://www.behatsdaa.org.il", api: "https://back.behatsdaa.org.il/api", organizationId: "20" });
export const beyachad = club({ id: "beyachad", name: "ביחד בשבילך", site: "https://www.hist.org.il", api: "https://server.hist.org.il/api", organizationId: "48" });
