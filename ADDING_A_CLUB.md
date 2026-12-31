# Adding a club or store

What you need to add a source. How the existing ones work is in [DESIGN.md](DESIGN.md#sources).

## 1. Before you start

**Is it worth it?** It should sell something the current sources don't, or sell it cheaper.

**Is its platform already here?** Then add one call in that file, not a new file:

| Platform | File | Add |
|---|---|---|
| Nofshonit ([DESIGN](DESIGN.md#בהצדעה)) | `src/sources/nofshonit.js` | `club({ id, name, site, api, organizationId })` |
| Finiti ([DESIGN](DESIGN.md#pais-plus-and-שלך)) | `src/sources/finiti.js` | `club({ id, name, site })`; with sign-in also `sendCode` and `checkCode`, as in `yours` |
| Cal's experience store | `src/sources/cal.js` | `store({ id, name, site })` |
| STYLE voucher store | `src/sources/style.js` | `store({ id, name, site })` |

**Can it be read?** Check by hand, from a home connection (some clubs refuse datacenters):

- `robots.txt` allows the paths you will read. This is a rule for new sources; no code checks it.
- The catalog opens without a sign-in. If only members can search, you need level 3.
- Prices are complete when signed out. A price you can't see is unknown (`htzone.js`).

**Stop at a captcha or a bot wall.** Do not solve puzzles, disguise the client or look for a way around. Pais refuses automated sign-ins, so it is search only; פועלים וונדר was not built ([DESIGN](DESIGN.md#sources)). The existing SMS sign-ins run the club's own page in Chromium (`browser.js`) and the owner types the SMS code. If the captcha asks for a puzzle, the sign-in fails (`whyNoCode` in `nofshonit.js`).

## 2. Levels of support

Levels are features, not a strict ladder: `yours` has 3 to 5 and no deals. Level 1 is required.

| Source | 1 search | 2 deals | 3 sign-in | 4 vouchers | 5 cart, pay |
|---|---|---|---|---|---|
| `behatsdaa` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `beyachad` | ✓ | ✓ | ✓ | ✓ | ✓ (no real payment tried) |
| `yours` | ✓ | | ✓ | ✓ | ✓ |
| `pais` | ✓ | ✓ | | | only `addToCart`, which returns the product page |
| `cal`, `diners`, `leumi`, `hot`, `isracard`, `isracardtop`, `amex`, `powercard` | ✓ | ✓ | | | |
| `htzone`, `max` | ✓ | | | | |

A source is a module, or an object from a factory, with these exports.

### Level 1: search and status (copy `max.js` for JSON, `cal.js` for HTML)

| Export | Input | Returns |
|---|---|---|
| `id` | | short unique string without `:` |
| `name` | | display name; also every offer's `source` |
| `search(need)` | string, 2+ characters | Promise of [offers](#3-the-offer); `[]` when nothing matches; throws when it can't read |
| `status()` | none | synchronous, no network: `{ready, note?, reason?, signed_in?, who?, login_failed?}` |

**Don't copy this from `max.js`:** it passes `title` and `details` through without `plain()`. The [example](#8-checklist-and-example) does this properly.

### Level 2: deals (copy `style.js` for sections, `cal.js` for a whole catalog)

`deals()` returns a Promise of offers, each with optional `sections: string[]`. For sections, return `inSections([[section, offers], ...])` from `deals.js`. An empty list counts as a failure. `deals.js` adds `first_seen` and the saving, drops `account`, and reuses a listing for 24 hours. The hosted server also re-reads it on a timer unless `status().ready === false`. Read pages one at a time.

### Level 3: sign-in, session check, sign-out on `/login` (copy `yours` in `finiti.js`, or `nofshonit.js`)

`web.js` shows every source that has `login`. For such a source, `status().ready` means signed in (`yours` still searches when it is `false`). If search needs the sign-in, throw with `kind: "signed_out"`.

| Export | Input → returns |
|---|---|
| `loginFields` | `[{name, label, type, autocomplete, inputmode, pattern}]` |
| `login(fields)` | → `{next}` (a code is awaited) or `{who}` |
| `pendingLogin()` | → `null` or `{prompt, field: {name, label, pattern}, finish}` |
| `finishLogin({code})` | → `{who}`; the key is the pending field's `name` |
| `check()` (optional) | → `{who}` |
| `logout()` | synchronous; ends a pending sign-in and deletes saved files |
| `probe()` | → `{session: "ok"\|"signed_out"\|"expired"\|"blocked"\|"error", who?, reason?}`, for the `status` tool |

- For SMS, `smsLogin({open, check, complete})` from `smsLogin.js` gives `pendingLogin`, `login`, `finishLogin` and `end` (call it from `logout`). The ID field must be named `id`; it is padded to nine digits.
  - `open(memberId)` sends the code and returns a step with `close()`.
  - `check(step, code)` throws so the code can be typed again.
  - `complete(step, checked)` returns `{who}`.
  - In `check` and `complete`, `step.id` is the padded ID.
- Errors (`refused` and `badAnswer` come from `smsLogin.js`): `refused(message)` is shown to the user as the club's answer. `kind: "signed_out"` or `"expired"` adds `login_url` to the `skipped` row. `badAnswer(name, status, text)` classifies an answer that is not JSON.

### Level 4: vouchers, orders, expiry (copy `nofshonit.js` or `finiti.js`)

- `vouchers(since?)` → rows `{source, account, order, item, quantity, paid, ordered, status, valid_until?, event_date?, code?, cvv?, link?, value?, balance?, balance_known, type?, check_in?, check_out?, cancel_by?, redeemed_on?, club_status?, error?}`. Dates are `YYYY-MM-DD`. `status` is `issued`, `partly_used`, `pending`, `used`, `expired` or `cancelled`.
- If one order can't be read, set `error` on its row and go on to the next (`finiti.js`; an ended session still throws). `tidyVouchers` always keeps such a row.
- `orders(since)` → one row per order: `{source, account, order, item, quantity, paid, ordered, status}`.
- Expiry has no function of its own. The `expiring` tool reads `event_date`, else `valid_until`, from `vouchers()`. `tidyVouchers` in `server.js` expires, merges and filters rows.

### Level 5: cart and paying (copy `nofshonit.js` for a real cart, `finiti.js` for one held pick)

- `addToCart(offerId, qty, {only})` → `{added: true, line_id, item, pay, gets, pay_here, cart, cart_had_other_items, removed_from_cart?, note?}`, or `{added: false, choose_one_of: offers}`, or `{added: false, note, url or pay_here}`.
- `cart()` → `{source, account, lines: [{line_id, item, qty, pay, pay_on_site?}], total}`.
- `removeFromCart(lineId, qty?)` → cart. `clearCart()` → cart plus `removed`.
- `preparePayment()` → `{source: id, title: name, code: {label, pattern}, cards?: [{id, label}], lines, total, cartKey}`.
- `pay(order, code, cardId)` → `{note}`. First check that the cart still matches `cartKey`.

`buy` makes a pay link only when the source has `pay` and paying is on. A source with `pay` also needs `vouchers` (level 4): `order_status` calls it after a payment.

## 3. The offer

| Field | Required | Rule |
|---|---|---|
| `offer_id` | yes | `<id>:<item>[:<variant>]`, the same on every run: `buy` routes by the prefix and `deals` tracks by it |
| `source` | yes | the source's `name`, not its `id` |
| `title` | yes | plain text |
| `pay` | yes, may be `null` | the price every member gets, or `null` when that is unknown. Never `0` or a guess |
| `gets` | yes, may be `null` | face or regular value, only when the site states it for this offer: a data field, or "בשווי"/"במקום" text (`faceValue` in `rank.js`). `null` when not above a known `pay` |
| `url` | expected | the offer's own page, on the club's host only (`storeUrl` in `src/rank.js`, `onSite` in `style.js`): the user signs in and pays there |
| `details`, `brand` | no | plain text, used for matching and terms |
| `price_text` | no | the site's words when there is no number (`htzone.js`) |
| `bonus_pay` | no | a price with a condition, which does not change `pay`: the regular price in `leumi.js`, `null` in `hot.js`, where not every member gets the price |
| `bonus_condition` | with `bonus_pay` | the condition, in Hebrew words; also when the price itself is not shown (`hot.js`) |
| `bonus_pay_estimated` | no | `true` when `bonus_pay` was computed, not read from the site (`htzone.js`) |
| `in_stock` | no | `false` when the site's data says sold out (`hot.js`); otherwise leave it out |
| `limits`, `offer_expires` | no | text such as `2 per month`, and a date (`nofshonit.js`) |
| `quota` | no | `{limit, used_this_month, remaining, resets_at}` by calendar month, Israel time (`nofshonit.js`). `remaining: 0` sorts last among equal matches |
| `account`, `sections` | no | the signed-in member; the deal sections |

A source that stops at its own page or result limit sets `cut` on the array `search` returns, only then: `Object.assign(offers, { cut: "first 3 pages" })`. `find_offers` reports it under `source_limits`.

Do not set `match`, `saving_pct`, `saving_doubtful`, `saving_percent_only`, `stores`, `max_pay_needs_condition`, `gets_estimated`, `first_seen` or `new`, or the fields `terms()` reads from the text; `rank.js`, `deals.js` and `server.js` add them. The one you may set is `in_stock: false`, from the site's data: `terms()` adds it only when the text says so. See [Ranking](DESIGN.md#ranking). A shop known by a Hebrew and an English name goes in `BRANDS` in `rank.js`.

## 4. Register it, and what else to change

- `src/server.js`: the import, `SOURCES`, and the `find_offers` description (club list, new fields). With `deals`, its description too. Tool source lists and `/login` follow from the exports.
- `src/index.js`: only for a background cache or a new command (see `pais`).
- A new setting: `.env.example` and README `## Configuration`. Touch `compose.yaml` and `compose.traefik.yaml` only if compose must read or default it (`env_file` already passes `.env`).
- `README.md`: `## What it does` (bullets and source table), `## Sign in`, `## Tools` (the `deals` row), `## Security and privacy` (a new data file or risk).
- `DESIGN.md`: the `## Sources` table, the Deals paragraphs, a platform section if it has sign-in or paying, `## Next`.
- `test/`: see [Tests](#7-tests).

## 5. Behaviour

- **Timeouts:** `AbortSignal.timeout(30_000)` on each request; existing code allows 90 s for a payment and 60 s for order history. `find_offers` and `deals` also stop waiting for a source after 45 s, and `status` after 20 s for `probe`. That does not cancel the request.
- **Few requests:** cap pages or items (`MAX_PAGES` in `leumi.js`, `take: "50"` in `max.js`, `DETAILED_RESULTS` in `nofshonit.js`). Read listings one at a time (`style.js`). Pause in a crawl (`pais.js`). `find_offers` shows at most 12 offers per source.
- **User-Agent:** a new source file sends `il-clubs-mcp`, as `htzone.js` and `pais.js` do. Don't copy the browser string from `cal.js` and others; if the site refuses `il-clubs-mcp`, treat that as a bot wall. A store or club added to an existing platform file uses what that file sends.
- **Clear errors:** throw on an HTTP error, a bot wall or an unexpected page. Never return `[]` for those: `parseResults` in `cal.js` looks for a marker that even an empty result has.
- **A failing source** throws and ends up under `skipped`; the others still answer. Don't catch it in `server.js`.
- **Site text is untrusted:** strip markup (`plain` from `pais.js`), cut long text before running regexes (`terms` in `rank.js`), never evaluate it as code, keep links on the site's host. `web.js` escapes what it shows (`esc`).

## 6. Safety

- IDs, SMS codes and payment codes are typed only on `/login` and `/pay/<id>`: never in the chat, tool arguments, logs, error messages or tests. A login error's message is shown and logged, so keep them out of it.
- Mask digits before logging a site's answer (`noDigits` in `finiti.js`). Don't log URLs with query strings (`where` in `nofshonit.js`).
- Save only what a later sign-in needs (a key or cookies), never a password or a code. Files go in `DATA_DIR`: create the folder, write with `mode: 0o600`, then `chmodSync` (`save` in `nofshonit.js`). `logout` deletes them.
- Saving a cookie session is off by default (`CLUBS_KEEP_SIGNED_IN`).
- **A payment is never retried** (`retry: false` in `nofshonit.js`). It goes only through the one-time pay page (`createPayLink`) and the spending limits (`capProblem`), both in `web.js`. Never add another way to pay. See [Paying](DESIGN.md#paying-the-code-never-goes-through-the-chat).
- In `pay`, throw `refused` only when nothing was charged. Any other error is shown as "unknown".

## 7. Tests

`npm test` runs offline. Stub `fetch` (`t.mock.method(globalThis, "fetch", ...)`), and point `DATA_DIR` at a temporary folder for anything that saves (`tempData` in `logic.test.js`). Export the parser so it can be tested alone. Public stores go in `test/stores.test.js`, club logic in `test/logic.test.js`, pages in `test/web.test.js`.

**Making a sample:** save one real answer by hand. Cut it to 2–4 records, keeping the structure the parser relies on. Remove cookies, tokens, names, ID, phone, email, member card number, voucher codes, CVV and personal links; use obvious fakes (ID `000000018`). Read the diff before committing.

| For | Cases |
|---|---|
| Every source | normal results; no results; a missing price (`null`); a changed or blocked site throws; a non-OK HTTP answer; Hebrew query and titles; links stay on the host |
| Level 2 | sections; an offer in two sections appears once; no sections or categories throws |
| Level 3 | a wrong code can be retyped; a second press sends one SMS; the saved file is `0600` and `logout` deletes it; an expired session |
| Level 4 | each status; missing dates; an order of several lines; one failing order does not lose the rest |
| Level 5 | a variant choice changes nothing; `only` leaves the item alone; a changed cart or total is not charged; the payment is sent once, also on a 401 or a timeout; over the cap is refused |

**Live check by hand,** from a home connection:

```bash
node src/index.js find "<a Hebrew shop name the club sells>"
```

Your `name` should appear as a `source` in `offers`, not under `skipped`, with its time in `took_ms`. `find` shows only matching offers, so also call the source directly (and `deals()` if it has one):

```bash
node --input-type=module -e 'const s = await import("./src/sources/max.js"); console.log(await s.search("וולט"))'
```

For a file with several sources, use the named export: `(await import("./src/sources/cal.js")).cal`.

For level 3 and up, run the pages locally (the sign-in needs Chromium: `npx playwright install chromium`) and open `http://localhost:8080/login`:

```bash
MCP_TRANSPORT=http MCP_AUTH_TOKEN=local-test-token-1234 CLUBS_PAY_URL=http://localhost:8080 node src/index.js
```

**Levels 4 and 5** need that running server: connect an MCP client to `http://localhost:3000/mcp` with the header `Authorization: Bearer local-test-token-1234`. The `find` and `node -e` commands are separate processes and don't see a sign-in held in the server's memory.

- Level 4: call `my_vouchers` (`status: "all"`), `orders` and `expiring`, and compare with the site.
- Level 5: start the server with `CLUBS_ALLOW_PAY=1` too, or `buy` returns no pay link. Call `find_offers`, `buy`, `get_cart`, `remove_from_cart` and `clear_cart`. These change your real club cart, and `buy` first empties it unless you pass `only: false`.
- **Paying is a real charge.** Only the owner does it, by choice, typing the code on the pay link; then call `order_status`. If nobody paid, write that paying was not checked live.

Compare a few prices with the site and open the links. In the pull request write the date, that it ran from a home connection, the queries, counts and times, what you compared, and what you did not check live. No personal data or codes.

## 8. Checklist and example

Copy into the pull request:

```markdown
- [ ] robots.txt, signed-out catalog and prices checked; no captcha or bot wall worked around
- [ ] Levels added: 1 / 2 / 3 / 4 / 5
- [ ] Unknown price stays null; gets only when the site states it; links stay on the club's host
- [ ] Timeout, request cap, clear errors; a failure shows under skipped
- [ ] No IDs, codes or personal data in logs, tests or samples; saved sign-ins are 0600
- [ ] Payment only through the pay page and limits, never retried (level 5)
- [ ] Offline tests for every case of the level; npm test passes
- [ ] Registered in SOURCES; README, DESIGN and .env.example updated as needed
- [ ] Live check written below
```

A minimal level 1 source. **It is made up:** `example.co.il` and its JSON are not a real API.

```js
// Example club: public JSON search, signed out. Buying is on the site.
import { faceValue } from "../rank.js";
import { plain } from "./pais.js";

export const id = "example";
export const name = "מועדון לדוגמה";

const SITE = "https://www.example.co.il";
const MAX_ITEMS = 50;

export function toOffers(items) {
  return items.map((i) => {
    const title = plain(String(i.title ?? ""));
    const details = plain(String(i.subtitle ?? ""));
    const pay = Number(i.price) || null;
    const value = faceValue(`${title} ${details}`);
    const url = new URL(i.path ?? "/", SITE);
    return {
      offer_id: `${id}:${i.id}`,
      source: name,
      title,
      details,
      pay,
      gets: value > pay ? value : null,
      url: url.origin === SITE ? url.href : SITE,
    };
  });
}

export function status() {
  return { ready: true, note: "public catalog; buy on the site" };
}

export async function search(need) {
  const res = await fetch(`${SITE}/api/search?q=${encodeURIComponent(need)}`, {
    headers: { "User-Agent": "il-clubs-mcp" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const answer = await res.json().catch(() => null);
  if (!Array.isArray(answer?.items)) throw new Error("no results (blocked or site change)");
  return toOffers(answer.items.slice(0, MAX_ITEMS));
}
```

Register it in `src/server.js` with `import * as example from "./sources/example.js";` and add `example` to `SOURCES`. Test it at least with a Hebrew title that has no price (`pay: null`, `gets` from "בשווי") and with a blocked page that throws.
