// Finiti's club platform (Pais Plus, שלך): Laravel JSON on the site itself, an XSRF cookie, Google's invisible captcha on sign-in.
import fs from "node:fs";
import path from "node:path";
import { openPage } from "../browser.js";
import * as paisCatalog from "./pais.js";
import { cents, daysAgo, israelDate } from "../rank.js";
import { badAnswer, refused, smsLogin } from "./smsLogin.js";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
// Checkout types the site sends elsewhere: 2 ships to an address, 3 and 5 pick seats or pay in the club's own frame.
const SITE_ONLY_CHECKOUT = new Set([2, 3, 5]);
// The platform also answers these when a code is out (102017: sent, 101146: one was sent already).
const CODE_OUT = new Set([0, 101146, 102017]);
// The site's session cookie lasts 30 idle minutes; the site itself pings keep-alive to extend it.
const KEEP_ALIVE_MS = 10 * 60 * 1000;
const CALENDAR_MONTHS = 4;
// marketing_status_id: 1 open, 3 partly used; 2 is used up and has nothing left to show.
const STATUS = { 1: "issued", 2: "used", 3: "partly_used" };
// Codes expire on a date or, like a card, in a month: "12/31" is the end of December 2031.
const expiry = (date) => {
  const m = String(date ?? "").match(/^(\d{2})\/(\d{2})$/);
  return m ? new Date(Date.UTC(2000 + Number(m[2]), Number(m[1]), 0)).toISOString().slice(0, 10) : date || undefined;
};
const keepSignedIn = () => process.env.CLUBS_KEEP_SIGNED_IN === "1";
const noDigits = (value) => JSON.stringify(value, (k, v) => (typeof v === "string" ? v.replace(/\d{3,}/g, "…") : typeof v === "number" && v > 99999 ? "…" : v));

const plain = (html) => String(html ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/** Posts from inside the club's page, with a fresh captcha token when `action` is given. */
async function postInPage(page, apiPath, body, action) {
  const { status, text } = await page.evaluate(
    async ([apiPath, body, action]) => {
      if (action) {
        const src = document.querySelector('script[src*="recaptcha/api.js"]')?.src;
        const key = (src && new URL(src).searchParams.get("render")) || window.__PRELOADED_STATE__?.config?.config?.recaptcha_public_key;
        if (!window.grecaptcha?.execute) {
          await new Promise((resolve, reject) => {
            const s = Object.assign(document.createElement("script"), { src: `https://www.google.com/recaptcha/api.js?render=${key}`, onload: resolve, onerror: reject });
            document.head.append(s);
          });
        }
        await new Promise((resolve) => window.grecaptcha.ready(resolve));
        body = { ...body, g_recaptcha_token: await window.grecaptcha.execute(key, { action }) };
      }
      const xsrf = decodeURIComponent(document.cookie.match(/(?:^|; )XSRF-TOKEN=([^;]+)/)?.[1] ?? "");
      const r = await fetch(apiPath, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/plain, */*", "X-XSRF-TOKEN": xsrf },
        body: JSON.stringify(body),
      });
      return { status: r.status, text: await r.text() };
    },
    [apiPath, body, action],
  );
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${apiPath} answered HTTP ${status} without JSON`);
  }
}

export function club({ id, name, site: SITE, sendCode, checkCode, search: catalogSearch, deals, catalogStatus, catalogWarning }) {
  // Cookies of the signed-in session. With CLUBS_KEEP_SIGNED_IN=1 they are saved and kept alive; otherwise a restart signs out.
  let jar = new Map();
  let session = null;
  let basket = null;
  const sessionFile = () => path.join(process.env.DATA_DIR || "data", `${id}-session.json`);
  const save = () => {
    if (!keepSignedIn()) return;
    fs.mkdirSync(path.dirname(sessionFile()), { recursive: true });
    fs.writeFileSync(sessionFile(), JSON.stringify({ ...session, jar: [...jar] }), { mode: 0o600 });
    fs.chmodSync(sessionFile(), 0o600);
  };
  // `mode` applies to new files only, so an existing one is narrowed at start, also with keeping signed in turned off.
  try {
    fs.chmodSync(sessionFile(), 0o600);
  } catch {}
  if (keepSignedIn()) {
    try {
      const saved = JSON.parse(fs.readFileSync(sessionFile(), "utf8"));
      jar = new Map(saved.jar);
      session = { ua: saved.ua, at: saved.at, who: saved.who };
    } catch {}
    setInterval(async () => {
      if (!session) return;
      try {
        const answer = await call("/member/keep-alive");
        if (answer?.status_code !== 0) {
          console.error(`${id}: keep-alive refused (${answer?.status_code}); signed out`);
          return signOut();
        }
        save();
      } catch (e) {
        if (!e.refused) console.error(`${id}: keep-alive failed: ${e.message}`);
      }
    }, KEEP_ALIVE_MS).unref();
  }

  const said = (json) => json?.status_msg || json?.message_text || json?.message || "request refused";
  const ok = (json) => {
    if (json?.status_code !== 0) throw refused(`${name}: ${said(json)}`);
    return json;
  };

  async function call(apiPath, body, { timeoutMs = 30_000 } = {}) {
    if (!jar.has("XSRF-TOKEN")) await prime();
    const res = await fetch(SITE + apiPath, {
      method: "POST",
      headers: {
        "User-Agent": session?.ua ?? UA,
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "X-XSRF-TOKEN": decodeURIComponent(jar.get("XSRF-TOKEN") ?? ""),
        Origin: SITE,
        Referer: `${SITE}/`,
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    });
    keep(res);
    const text = await res.text();
    // Signed out, the club redirects /member/ calls to its home page. A bot wall's page is not the club ending the session.
    const ended = (res.status >= 300 && res.status < 400) || ((res.status === 401 || res.status === 419) && !/<html/i.test(text));
    if (session && ended) {
      signOut();
      throw Object.assign(refused(`${name}: the club ended the session. Give the user login_url from the status tool to sign in again.`), { kind: "expired" });
    }
    try {
      return JSON.parse(text);
    } catch {
      throw badAnswer(name, res.status, text);
    }
  }

  function keep(res) {
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
    }
  }

  // Signed out, the site still answers search and product pages once it has handed out its XSRF cookie.
  async function prime() {
    const Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    keep(await fetch(`${SITE}/`, { headers: { "User-Agent": UA, ...(Cookie && { Cookie }) }, signal: AbortSignal.timeout(30_000) }));
  }

  function signOut() {
    session = null;
    basket = null;
    jar = new Map();
    fs.rmSync(sessionFile(), { force: true });
  }

  const needSession = () => {
    if (!session) throw new Error(`${name}: not signed in. Give the user login_url from the status tool.`);
  };

  /** Opens the club's site in Chromium and asks it to send the SMS; the code is checked later in the same page. */
  async function requestCode(memberId) {
    const { browser, page } = await openPage(`${SITE}/`);
    try {
      // The captcha scores the visit, so the page gets a moment like a person's before asking for the code.
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(3000);
      const { answer, device } = await sendCode(page, memberId);
      if (!CODE_OUT.has(answer?.status_code)) {
        const why = said(answer).replace(/\d{5,}/g, "…");
        console.error(`login ${id}: sending the code refused: ${noDigits(answer)}`);
        throw refused(`${name}: ${why}`);
      }
      return { page, device, close: () => browser.close() };
    } catch (e) {
      await browser.close();
      throw e;
    }
  }

  const loginFields = [{ name: "id", label: "תעודת זהות", type: "text", autocomplete: "username", inputmode: "numeric", pattern: "\\d{5,9}" }];

  const { pendingLogin, login, finishLogin, end } = smsLogin({
    open: requestCode,
    check: async (step, otp) => {
      // The app deletes window.__PRELOADED_STATE__ once read; its script tag stays in the page.
      const channel = await step.page.evaluate(() => document.documentElement.innerHTML.match(/"site_channel":"(\w+)"/)?.[1]).catch(() => undefined);
      const [apiPath, body] = checkCode({ memberId: step.id, otp, device: step.device, channel });
      return ok(await postInPage(step.page, apiPath, body, "login"));
    },
    complete: async (step) => {
      const host = new URL(SITE).hostname;
      const cookies = await step.page.context().cookies();
      jar = new Map(cookies.filter((c) => host.endsWith(c.domain.replace(/^\./, ""))).map((c) => [c.name, c.value]));
      session = { ua: await step.page.evaluate(() => navigator.userAgent), at: Date.now(), who: null };
      // The code was accepted in the browser; the session has to work from here too.
      try {
        const info = ok(await call("/member/info"));
        session.who = (info.member_info ?? info.member ?? {}).first_name ?? null;
        save();
      } catch (e) {
        signOut();
        throw refused(`הקוד התקבל, אבל החיבור לא עבד מחוץ לדפדפן (${e.message}). לא נשמר דבר.`);
      }
      return { who: session.who };
    },
  });

  function status() {
    return {
      ready: Boolean(session) || !sendCode,
      signed_in: Boolean(session),
      ...(session
        ? { who: session.who, since: new Date(session.at).toISOString() }
        : sendCode
          ? { reason: "not signed in; search still works" }
          : { note: "public catalog: search here, buy on the site from the offer's url" }),
      ...(catalogStatus && { catalog: catalogStatus() }),
    };
  }

  /** A live check of the session, for the status tool. */
  async function probe() {
    if (!session) return { session: "signed_out" };
    try {
      ok(await call("/member/info"));
      return { session: "ok", who: session.who };
    } catch (e) {
      return { session: e.kind ?? "error", reason: e.message };
    }
  }

  async function check() {
    needSession();
    const info = ok(await call("/member/info"));
    return { who: session?.who ?? (info.member_info ?? info.member ?? {}).first_name ?? null };
  }

  function logout() {
    end();
    signOut();
  }

  async function search(need) {
    if (catalogSearch) return catalogSearch(need);
    const found = ok(await call("/search", { value: need }));
    if (!Array.isArray(found.products)) throw new Error("unexpected answer (site change)");
    return found.products.map((p) => {
      const pay = Number(p.club_price) || null;
      const market = Number(p.market_price);
      return {
        offer_id: `${id}:${p.product_id}`,
        source: name,
        account: session?.who ?? undefined,
        title: plain(p.name),
        details: plain(p.short_description),
        pay,
        gets: pay && market > pay ? market : null,
        url: `${SITE}/product/${p.product_id}`,
      };
    });
  }

  // No cart on this platform: the order is made when the user pays. The server holds one pick, which a new pick replaces.
  const pickLine = () => ({ line_id: `${id}:${basket.key}`, item: basket.item, qty: basket.qty, pay: basket.total });

  async function cart() {
    return { source: name, account: session?.who ?? null, lines: basket ? [pickLine()] : [], total: basket?.total ?? 0 };
  }

  async function removeFromCart(lineId, qty) {
    if (!basket || ![`${id}:${basket.key}`, `${id}:${basket.key.split(":")[0]}`].includes(lineId)) throw refused(`${name}: ${lineId} is not in the cart.`);
    if (qty && qty < basket.qty) await addToCart(`${id}:${basket.key}`, basket.qty - qty);
    else basket = null;
    return cart();
  }

  async function clearCart() {
    const removed = basket ? [pickLine()] : [];
    basket = null;
    return { ...(await cart()), removed };
  }

  async function addToCart(offerId, qty) {
    const [, productId, priceId] = offerId.split(":");
    if (!session) return { added: false, pay_here: `${SITE}/product/${productId}`, note: `Not signed in to ${name} here: the user buys it on the site (pay_here), signed in there.` };
    const product = ok(await call(`/product/${encodeURIComponent(productId)}`, { sale: "-2" })).product;
    const url = `${SITE}/product/${productId}`;
    if (SITE_ONLY_CHECKOUT.has(Number(product.checkout_type_id))) {
      return { added: false, note: "This one needs an address or seats; buy it on the site.", url };
    }
    const prices = product.prices ?? [];
    const price = prices.find((p) => String(p.pricelist_price_id) === priceId) ?? (prices.length === 1 ? prices[0] : null);
    if (!price) {
      return {
        added: false,
        choose_one_of: prices.map((p) => {
          const pay = Number(p.club_price);
          const market = Number(p.market_price);
          return { offer_id: `${id}:${productId}:${p.pricelist_price_id}`, title: plain(p.pricelist_name), pay, gets: market > (pay || 0) ? market : null };
        }),
      };
    }
    if (price.max_buy_per_purchase > 0 && qty > price.max_buy_per_purchase) throw refused(`${name}: at most ${price.max_buy_per_purchase} per purchase.`);
    const item = plain(price.pricelist_name || product.name);
    const club = Number(price.club_price);
    const later = Number(price.discounted_price);
    const atClub = await clubPriceUnits(product, price, productId, qty);
    const extra = qty - atClub;
    if (extra && !later) throw refused(`${name}: only ${atClub} left at the club price this month.`);
    const replaced = basket && pickLine();
    basket = {
      key: `${productId}:${price.pricelist_price_id}`,
      item,
      qty,
      total: atClub * club + (extra && extra * later),
      line: { product_stock_id: price.product_stock_id, pricelist_price_id: price.pricelist_price_id, quantity: qty, variation_setting_id: price.variation_setting_id },
    };
    const value = Number(price.market_price) * qty;
    return {
      added: true,
      line_id: `${id}:${basket.key}`,
      item: `${item} × ${qty}`,
      pay: basket.total,
      gets: value > basket.total ? value : null,
      pay_here: url,
      ...(extra && { note: `Monthly limit: ${atClub} × ${club} ₪ at the club price, ${extra} × ${later} ₪ above it.` }),
      ...(replaced && replaced.line_id !== `${id}:${basket.key}` && { removed_from_cart: [replaced] }),
      cart: await cart(),
      cart_had_other_items: false,
    };
  }

  // The club price holds while both the member's monthly balance and the product's own monthly limit last; past that the site charges discounted_price.
  async function clubPriceUnits(product, price, productId, qty) {
    const uses = Number(price.eligibilities_use);
    if (!uses) return qty;
    let left = product.available_eligibilities_number == null ? Infinity : Number(product.available_eligibilities_number);
    const limit = Number(product.eligibility_sale_limit_period_quantity);
    if (limit && Number(product.eligibility_sale_limit_period_id) === CALENDAR_MONTHS && Number(product.eligibility_sale_limit_period_length) === 1) {
      const month = israelDate().slice(0, 7);
      // A member buys at most ~10 orders a month, so this month fits on the first page.
      const { orders } = ok(await call("/member/orders/1", { marketing_status_id: null }));
      const used = (orders ?? [])
        .filter((o) => String(o.product_id) === productId && String(o.order_date).startsWith(month))
        .reduce((n, o) => n + Number(o.eligibilities_used || 0), 0);
      left = Math.min(left, limit - used);
    }
    return Math.max(0, Math.min(qty, Math.floor(left / uses)));
  }

  async function savedCards() {
    const now = new Date();
    const cards = (ok(await call("/member/fop/get")).payment_methods ?? []).filter(
      (c) => Number(c.expire_year) > now.getFullYear() || (Number(c.expire_year) === now.getFullYear() && Number(c.expire_month) >= now.getMonth() + 1),
    );
    if (!cards.length) throw refused(`${name}: there is no saved card on the account. Save one on the site (personal area → payment methods) first.`);
    return cards;
  }

  async function preparePayment() {
    needSession();
    if (!basket) throw refused(`${name}: nothing picked yet; call buy with an offer_id.`);
    const cards = (await savedCards()).map((c) => ({
      id: String(c.id),
      label: [c.card_hebrew_name, c.card_holder_name, c.digits && `•••• ${c.digits}`].filter(Boolean).join(" · "),
    }));
    const { total } = basket;
    return {
      source: id,
      title: name,
      code: { label: "3 הספרות שבגב הכרטיס (CVV)", pattern: "\\d{3,4}" },
      cards,
      lines: [pickLine()],
      total,
      cartKey: JSON.stringify([basket.key, basket.qty, total]),
    };
  }

  /** Creates the order and charges the saved card once. A timeout leaves it unknown whether it was paid, so it is never retried. */
  async function pay(order, cvv, cardId) {
    needSession();
    if (!basket || JSON.stringify([basket.key, basket.qty, basket.total]) !== order.cartKey) {
      throw refused(`הבחירה ב${name} השתנתה מאז שנוצר הקישור. לא שולם; צריך לבקש קישור חדש.`);
    }
    const card = (await savedCards()).find((c) => String(c.id) === cardId);
    if (!card) throw refused(`הכרטיס שנבחר כבר לא שמור ב${name}. לא שולם; צריך לבקש קישור חדש.`);
    const picked = basket;
    basket = null;
    const { summary } = ok(await call("/member/eligibility/check", { products: [picked.line], delivery: null, sale_categories: "-2", only_check_eligibility: "N" }));
    if (!summary?.order_id) throw refused(`${name}: the club made no order. Not paid.`);
    if (Number(summary.total_value) !== order.total) {
      throw refused(`${name} priced the order at ${summary.total_value} ₪, not ${order.total} ₪. Not paid; the unpaid order lapses on the site.`);
    }
    const result = await call("/member/fop/order/pay", { card_id: card.id, cvv, order_id: summary.order_id, redirect_url: "threeDSecure" }, { timeoutMs: 90_000 });
    if (result?.status_code === 0) return { note: `הזמנה ${summary.order_id} שולמה. השובר יופיע ב"ההזמנות שלי" באתר ${name}.` };
    if (result?.status_code === 200) throw refused(`הבנק ביקש אימות נוסף (3-D Secure), שאי אפשר להשלים מכאן. לא שולם; אפשר להשלים את הזמנה ${summary.order_id} באתר.`);
    // A plain refusal (a wrong CVV, a declined card) charged nothing, so the pick stays for a new link.
    basket = picked;
    throw refused(`${name}: ${said(result)}`);
  }

  async function orders(since) {
    needSession();
    const found = [];
    for (let page = 1; page <= 10; page++) {
      const batch = ok(await call(`/member/orders/${page}`, { marketing_status_id: null })).orders ?? [];
      found.push(...batch.filter((o) => String(o.order_date) >= since));
      if (!batch.length || String(batch.at(-1).order_date) < since) break;
    }
    return found.map((o) => {
      const clubStatus = o.marketing_status_name ?? o.status_name;
      return {
        source: name,
        account: session?.who ?? null,
        order: o.order_id,
        item: plain(o.product_name),
        quantity: o.total_quantity,
        paid: o.total_value,
        ordered: String(o.order_date).slice(0, 10),
        status: STATUS[o.marketing_status_id] ?? (/cancel|בוטל/i.test(clubStatus) ? "cancelled" : "issued"),
        club_status: clubStatus,
      };
    });
  }

  async function vouchers(since = daysAgo(365)) {
    const rows = [];
    // One at a time: a burst can trip the site's bot wall, and a refusal there ends the session.
    for (const order of await orders(since)) {
      const row = { ...order, balance_known: false };
      let codes = [];
      // Used-up orders have nothing left to show.
      if (row.status === "issued" || row.status === "partly_used") {
        try {
          codes = ok(await call(`/member/order/${row.order}`)).codes ?? [];
        } catch (e) {
          if (!session) throw e;
          row.error = e.message;
        }
      }
      if (!codes.length) rows.push(row);
      const each = codes.length > 1 && codes.length === row.quantity ? { quantity: 1, paid: cents(row.paid / codes.length) } : {};
      for (const c of codes) {
        const balance = c.balance ?? undefined;
        rows.push({ ...row, ...each, code: c.code, cvv: c.cvv || undefined, valid_until: expiry(c.expire_date), balance, balance_known: balance != null, link: c.code_url || undefined });
      }
    }
    return rows;
  }

  // A club without a sign-in only searches; buy hands back the product page.
  if (!sendCode) return { id, name, status, search, addToCart, deals, warning: catalogWarning };
  return { id, name, loginFields, pendingLogin, login, finishLogin, check, logout, status, probe, search, cart, removeFromCart, clearCart, addToCart, preparePayment, pay, vouchers, orders };
}

export const pais = club({
  id: "pais",
  name: "פיס פלוס",
  site: "https://paisplus.co.il",
  // No sign-in: Pais refuses every one from an automated browser, so its offers are bought on the site.
  search: paisCatalog.search,
  deals: paisCatalog.deals,
  catalogStatus: paisCatalog.status,
  catalogWarning: paisCatalog.warning,
});

export const yours = club({
  id: "yours",
  name: "שלך",
  site: "https://yours.co.il",
  // The site signs members in through its one-time-code flow; otp_method 1 is SMS.
  sendCode: async (page, memberId) => ({ answer: await postInPage(page, "/member/password-recovery", { member_reference: null, id_number: memberId, otp_method: 1 }, "login") }),
  checkCode: ({ otp }) => ["/member/otp-validate", { otp }],
});
