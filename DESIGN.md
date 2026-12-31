# il-clubs-mcp: design

You type what you need ("400 ₪ at Nike", "2 Cinema City tickets", "a Shufersal voucher"). The server asks every supported club and coupon site and ranks what you would actually pay. It buys the one you pick after you approve it on a one-time pay page.

## Shape

- **Two ports in one container.** A Node MCP server, MCP over HTTP with a bearer token, meant to sit behind an MCP gateway that handles sign-in. A pay page on a second port: on localhost only by default (`compose.yaml`), or routed on its own host name behind an access proxy that admits only you (`compose.traefik.yaml`).
- **Where it runs.** It must run from a home IP. בהצדעה sits behind Imperva and answers datacenter and unknown clients with a 403.
- **Sources.** Each source is one file in `src/sources/` exporting `search(need)` and `status()`. Where it can, it also exports `addToCart`, `vouchers`, `preparePayment` and `pay`.

```js
Offer = { offer_id: "behatsdaa:1234:5", source, title, details,
          pay: 85, gets: 100,        // gets = face value, null when unknown or not above pay
          limits: "2 per month · valid until 2027-03-01", url }
```

An offer may also carry:

| Field | Meaning |
|---|---|
| `bonus_pay`, `bonus_condition` | a price with a condition, and the condition in words |
| `bonus_pay_estimated` | `bonus_pay` was computed from `gets` and a stated percent (Hitechzone) |
| `saving_percent_only` | `saving_pct` comes from a stated percent; there is no price |
| `min_spend` | the smallest purchase the text says it needs |
| `limits_loaded: false` | the offer's purchase limits were not read |
| `stores` | `[{source, offer_id, url}]` of every store that sells the identical voucher (`find_offers`) |
| `max_pay_needs_condition` | within `max_pay` only at `bonus_pay` (`find_offers`) |

## Tools

- **`find_offers(need, max_pay?, min_match?)`:** asks every source at once, 45 s timeout each, and ranks the offers. A source that is signed out, not configured or failing is listed under `skipped`, never dropped silently. A source whose catalog is more than 3 days old is listed under `warnings` with `catalog_date` and a `note`, also when none of its offers matched. `max_pay` is held against `bonus_pay` when there is one. The answer also has, each only when non-empty:
  - `best_if_you_qualify`: up to 5 offers whose conditional price beats what everyone pays;
  - `left_out: {total, by_source}`: offers dropped by the caps of 12 per source and 40 in all;
  - `source_limits: [{source, limit}]`: sources that stopped at their own limit, also when none of theirs is shown.
- **`status`:** which sources are signed in, and `login_url`, the sign-in page. A catalog more than 3 days old adds `catalog.note`.
- **`buy(offer_id, qty)`:** puts the offer in your cart on that club. Where the source can pay, it also returns `pay_link`. If the offer has several variants, it returns them to choose from.
- **`buy(source)`** with no `offer_id`: a new link for the cart as it stands, after a link expired or a code was refused, so nothing is added twice.
- **`my_vouchers(source?, status?, since?, until?, expiring_within_days?, brand?)`:** what you bought, with codes, value, balance and expiry, read live from the club.
- **`deals(source?, section?, days?, only_new?, limit?)`:** each club's deals as it lists them, without a search (see Deals below). Pais's `checked_at` is when its oldest listed prices were read, and more than 3 days after that its entry has `warning` with `catalog_date` and `note`.
- **`orders(since?, source?)`:** one row per order with what was paid, and totals per club. **`expiring(days)`:** open vouchers, tickets and bookings due soon, without codes.
- **`add_voucher(issuer, title, value?, balance?, valid_until?, note?)`:** a gift card or voucher the user got elsewhere.
- **`update_voucher(id, ... | spend)`:** changes a hand-added one; `spend` lowers its balance.
- **`remove_voucher(id)`:** removes a hand-added one and its code.
- **`order_status(pay_link | source + order)`:** what became of a pay link (`waiting`, `paying`, `paid`, `not_paid`, `unknown`, `expired`, `emptied`), kept in memory for a day; when paid, the club's new vouchers.

## Vouchers added by hand

`own.js` keeps them in `DATA_DIR/own-vouchers.json` (mode 600). It is not a source, so `find_offers`, `buy` and `status` don't see it. `my_vouchers`, `expiring` and the reminder add its rows.

- A code or CVV is typed and read only on `/vouchers` (beside `/login`, same access proxy). No tool takes one or returns one; answers say `code_saved`. A saved code of 6+ characters typed into a title or note is masked, and a run of 12+ digits there is refused.
- It is stored in plain text, as the club keys are: a key kept on the same host would add nothing.
- Every change is a synchronous read, change and rename over the file, so calls in one process can't interleave. Processes sharing a data folder are not locked.
- A file that can't be read or has the wrong shape is an error and is never written over; the error quotes none of it.

## Reminder

With `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` set, the hosted server (`reminder.js`) sends a Telegram message about what is about to expire: the only outbound traffic to a party other than the clubs. It only sends (`sendMessage`, plain text): no webhook, polling or commands.

- From `CLUBS_REMINDER_HOUR` (Israel time) it asks the clubs once a day, 180 s each at most, through `dueRows`, the function behind the `expiring` tool.
- A voucher is announced once per threshold in `CLUBS_REMINDER_DAYS`. The message holds the club, title, quantity, balance or value and date; codes, CVVs, links and long digit runs never go in. What doesn't fit in one message goes the next day.
- A club that fails is named at most once a week, and only if it was used before. A message Telegram doesn't take is tried again the next day.
- `DATA_DIR/reminder.json` (mode 600): the day of the last check, written before the clubs are asked, a hash per announced voucher (no code in it), and per club whether it ever answered and when its failure was last told.

## Paying: the code never goes through the chat

A club payment needs one secret from you: בהצדעה's 5-digit quick code, or a CVV for clubs that keep your card (שלך). It is typed on the pay page, never in the chat, where it would go to the model and stay in the client's history.

1. `buy` fills the cart, reads it back from the club line by line, and returns a link: `https://<pay host>/pay/<random 128-bit id>`.
2. The page shows every line of the cart and the total, both as the club reports them. You type the code and press pay.
3. The server sends the code to the club for that one request and forgets it. It is not stored or logged.

**Rules on the link:**
- It works once, for 10 minutes, whatever the outcome. The link is claimed before the club is called, so a double press pays once. A second press or a reload gets the same result page, after the payment finishes; the page is kept in memory, so after a restart the link only says it is no longer valid. A wrong code means a new link, so a code is never tried twice: בהצדעה blocks the quick code after wrong tries.
- Before paying, the server reads the cart again. If it changed since the link was made, it pays nothing.
- Only you can complete a payment. Text in a club's catalog could steer the model, but the model can't type your code.

**Server settings:**
- Paying is off unless `CLUBS_ALLOW_PAY=1`.
- Hard caps: `CLUBS_MAX_ORDER_ILS` (default 300) per order and `CLUBS_MAX_DAY_ILS` (default 600) per day. Unset or empty means the default; a value that is not a number of 0 or more (for example `300 ILS` or `Infinity`) refuses every payment and names the setting. The day is the Israeli one. The day total is kept in `spent.json` in the data folder, recorded before the club is called and taken back only on a clear refusal, so a payment with an unknown outcome, or one cut off by a crash, counts toward the day. A damaged or unwritable file refuses payment.

**Outcomes:**
- **Club refusal** (wrong code, blocked code, not the club card): the page says nothing was paid.
- **Anything else** (timeout, network): it says it's unknown whether it went through, so check `my_vouchers` before trying again. It never retries by itself.

## Ranking

- **Matching (`rank.js`, one scorer for every source):** the sites' own searches are loose (they match parts of words and SEO keywords), so `find_offers` keeps only offers that name the query, in whole words, under any of its names (a short list maps Hebrew and English shop names: וולט ↔ Wolt). A Hebrew word may carry one or two prefix letters ("בסינמה"); a name right after a number doesn't count ("12 וולט" is volts). `match` says how:
  - `brand`: the brand field or the title starts with it, the title says "at/for" it ("בסינמה סיטי", "לוולט", "לרשת רמי לוי", "ברשת חנויות X", "בסניפי X"), or the Latin name is in the title;
  - `title`: elsewhere in the title ("כיסא אוכל וולט");
  - `details`: in the details only, or all of a multi-word query's words somewhere.
  `min_match` (default `title`) sets the weakest match shown; the note says how many were left out. If nothing names the query, the sites' own matches come back with a note. If `min_match` would leave nothing and the query is named only in details (fuel), those offers come back with a note (which says so when their titles have all the words, apart).
- **One typo:** the sources are searched for the words as typed. Only when no offer has them in its title or brand, nor all of them apart in the two together, a word or name that is one added, dropped, changed or swapped letter away from a shop name in the list is replaced by it ("מקדונלס" → "מקדונלדס"), once per query, and the sources that answered are asked once more, within the call's 45 seconds. The corrected results are used only when they match better; `used_name` and the note say so, and `need` keeps what was typed. If the second round could not reach every source and found nothing better, the note offers the name. Only names of 5 letters or more are guessed, from a typed word of 4 or more, and never for a known name, a listed exception ("castor", "גוד פארק") or a word close to two different shops.
- **Order:** best match first; within it, sold-out offers ("אזל המלאי", `in_stock: false`) last, then the highest `saving_pct = 1 - pay/gets` (when the face value is known), then the cheapest, then unknown prices. At most 12 per source and 40 in all. Conditional prices are never a sort key.
  - **Percent only:** an offer with no `pay`, `bonus_pay` or `bonus_condition` whose text states "N% הנחה" or "הנחה של N%" has `saving_pct: N` and `saving_percent_only: true`; the smallest when there are several, doubtful over 75. A text with any condition word ("עד", a range, some members, "בלבד", "נוספת", a second item, a purchase it depends on, cashback) has no percent saving.
  - A saving over 75% counts only when the text states the value ("בשווי ₪100"). A store's "במקום" list price can be inflated: Cal and Diners list courses at 299 "instead of" 6,900. Such a row keeps its `saving_pct`, gets `saving_doubtful: true`, and ranks as an unknown saving. Live on 2026-12-19, this flagged 7 of Cal's 1,040 deals and 1 of Isracard TOP's ~900.
- **Conditional prices:** `best_if_you_qualify` takes the offers with a `bonus_pay` (not sold out or used up, within `max_pay`) before grouping and caps, and keeps those that beat the ordinary prices (`pay` > 0, available, same `units`). With `gets` (a `saving_doubtful` one counts as none): below the lowest `pay` for at least that value, or, when none covers it, a lower share of the value (`bonus_pay / gets` against `pay / gets`). Without `gets`: below the lowest ordinary `pay`. Best match first, then the lowest share of value.
- **The same voucher from several stores** is one entry, its best ranked row, before the caps: equal brand, `pay`, `gets` and terms, from different sources, and either an equal title (quotes and punctuation aside) or the same product numbers (model codes, or 4 digits or more in the title; a word of digits then letters, as "10bis", "3D" or "4K", is not a product number) with one title's words all in the other's. Offers without a price or value, and personal or conditional ones (`account`, `limits`, `quota`, `bonus_pay`, `bonus_condition`), are never merged.
- **One product number at different prices** stays separate, cheapest first: within one match tier and availability, those offers trade places by `pay`.
- **Face value:** comes from the club's data (בהצדעה `giftCardValue`) or from the text ("בשווי 200 ₪", "במקום 49 ₪"). An offer that names the brand but states no face value (Pais's tickets) borrows it from a brand offer with the same `units` that is the same product or ticket type, the lowest value when several are: `gets_estimated: true`. Same means equal core title words (without the shop's name and words on how or when it is used; `כרטיס` stays, so popcorn alone is not a ticket), the same model codes in title or details (Latin letters with a number, as "V8" or "SV-25", and what follows "דגם"), and the same brand field when both have one.
- **Terms** (`terms()` in `rank.js`): fields read from the offer's own words, each left out when the text doesn't say: `in_stock: false` ("אזל המלאי"), `counts_toward_quota: false` ("לא מוריד מזכאות"), `weekend_ok`, `holidays_ok`, `valid_days` ("בימי חמישי בלבד"), `units` and `pay_per_person` (זוגי, 1+1, "4 כרטיסים"; neither for bedding named in the title, a bed's size ("למיטה זוגית") is not two people, and "יחיד/זוגי", "יחיד-זוגי" or "יחיד ו/או זוגי" is not a couple), `redeem` (`box_office`, `online_seat`, `app`), `extra_fees` ("בתוספת 4.9 ₪"), `exclusions` ("לא כולל 3D"), `min_spend` ("בקנייה מעל 200 ₪"; a card's spending condition is not one). Leumi offers carry `bonus_pay`, the price within the Leumi card's monthly bonus quota; `pay` stays the regular price. HOT offers use `bonus_pay` too, for the הוטיותר price (a record with a `benefitGroup`, a reading from the site's own lists and texts, not a documented field); there `pay` is unknown, since not every member gets that price. A HOT record with `awaitingRestocking: true` is `in_stock: false` (read from the field's name and the home page's out-of-stock messages).
- **Quota** (בהצדעה, ביחד בשבילך): the club states `monthlyLimit` per variant but not how many are left, so `quota: {limit, used_this_month, remaining, resets_at}` counts that variant in the member's order history for the calendar month (Israel time), cancelled orders included. Order history supports counting per variant and per calendar month. Physical goods carry the club's placeholder expiry 2030-01-01, which is dropped. The history is reused for 10 minutes and cleared after a payment. An offer with `remaining: 0` goes after the open ones, like a sold-out one.

## Sources

| Source | Login | Search | Pay | My vouchers |
|---|---|---|---|---|
| Pais Plus | none: it refuses every sign-in from an automated browser | daily crawl of the public catalog | no, on the site (`buy` returns the product page) | no |
| שלך | SMS through Chromium; with `CLUBS_KEEP_SIGNED_IN=1` the session is saved and kept alive | its search API, signed out | the saved card picked on the pay page + CVV | order list with codes, CVV and balance for vouchers not yet used up |
| Hitechzone | none | its public MCP; member prices show as unknown | no | no |
| כאל, דיינרס | none | the store's own search page (`/searchresults.php?search_key=`), parsed from HTML | no, on the site | no |
| לאומי בונוס | none; one `HEAD /` hands out the session and XSRF cookies | `POST /search/<q>/N`; the provider is the brand; `discounted_price` is `pay`, the lower bonus price is `bonus_pay` | no, on the site | no |
| max | none | `onlinelcapi.max.co.il/api/search/search` (www sits behind a captcha wall); prices parsed from the subtitle text | no, on the site | no |
| מועדון הוט | none | `GET api.hot.co.il/search/api/benefits/`, signed out, up to 3 pages of 30; deals from the data embedded in the home page. `cms.hot.co.il` answers with a bot wall and is not used | no, on the site | no |
| ישראכרט, ישראכרט TOP, אמריקן אקספרס, PowerCard | none | the STYLE stores' search page (`/?page=s&s=`); prices in the cards' `data-item-price`/`data-item-original-price`; search is loose; the card's brand is the offer's brand. TOP prices are lower and need a TOP card. PowerCard (`powercard.style.co.il`) may need a PowerCard card: §6 of its terms says entering, viewing and buying are for club members only, though the catalog opened signed out and neither the terms nor robots.txt forbid automated reading | no, on the site | no |
| בהצדעה | one SMS sign-in on the login page (through Chromium), then a key of the server's own | signed in | quick code | yes |
| ביחד בשבילך | same as בהצדעה | same code | same code, not tried with a real payment | yes |
| פועלים וונדר | not built: Imperva, and the catalog lives in the app | | | |

A source that stops at its own limit says so (`cut` on its offers, `source_limits` in the answer): Leumi, HOT and Hitechzone after 3 pages; max at 50 results and both Nofshonit clubs at 20 categories, where there may be more (no total is read). Nofshonit reads variants and limits for the first 5 categories; the rest, and any that fail, say `limits_loaded: false`.

A Hitechzone subtitle's "N% הנחה לסטטוס X" becomes `bonus_condition`; with no price shown and a known value, also an estimated `bonus_pay`.

A search answer of an unexpected shape is an error, so the source is listed under `skipped`; it is not an empty result.

Hitechzone and max offer links are https on the store's own domain (subdomains included); any other link is replaced by the store's home page.

## בהצדעה

The site is a React app on **Nofshonit's** club platform:
- JSON under `https://back.behatsdaa.org.il/api` (the site is `www.`; cookies are on `back.`)
- an `OrganizationId: 20` header
- a cookie session

ביחד בשבילך runs on the same platform: site `https://www.hist.org.il`, API `https://server.hist.org.il/api`, `OrganizationId: 48`, the same calls and the same SMS login page. `src/sources/nofshonit.js` builds both clubs from those three values; each keeps its own key file (`/data/<club>.json`) and session.

**Login.** Members sign in by SMS code only; the password form is left for the club's service staff ("התחברות לנציגי שירות").
- **SMS code:** `POST /users/loginBySms?memberId=` with an invisible Google reCAPTCHA token in a header. The captcha only runs on the club's own site (the phone app is the same site in a web view), so the server can't do it.
- **"Biometric" login:** the phone app's Face ID (react-native-biometrics). It registers an RSA-2048 public key (`POST /users/UpdateBiometricToken {memberId: "", publicKey: base64 SPKI}`; the app never fills `memberId`, so the club takes the member from the session) and signs in by signing the unix time: `/users/authenticate {PrivateBiometricToken: base64 signature, PaylodBiometricToken: base64(seconds), Id: 9-digit ID, LoginType: 8}`, both with `native: true`. There is no passkey on the website.

The server signs in the second way, with a key of its own, and gets there through one SMS sign-in. On `/login` (same host and access proxy as the pay page) you type your ID. The server opens the club's login page in Chromium, submits the ID there (the captcha runs in that page) and waits for `loginBySms` to answer. You type the SMS code on `/login`; the server checks it through the same page (`validateLoginBySms`), registers a fresh key from that session, closes the browser, and signs in once with the key from plain Node. The key is saved (`/data/behatsdaa.json`, mode 600) only if that works. A wrong code can be typed again; the browser closes after 10 minutes. No SMS code or password is stored, and none passes through the chat. A refused automatic login is not retried for an hour; the check button on the page retries at once.

If Google's captcha asks the server's browser for a puzzle, the SMS is never sent and the page says so. That is the most likely failure.

**One key per member:** registering the server's key turns off Face ID in the phone app. Turning Face ID back on in the app replaces the server's key, and the server then needs a new SMS sign-in.

**Paying** (`POST /order/purchase`) pays the **whole cart**. With a saved club card, `pinCode` carries the member's 5-digit quick code and the card fields stay empty. The buyer fields (name, ID, mobile, email) are sent from `getCurrentUser`, as the site's pay form fills them; sent empty, the club answers "שגיאה כללית".
- `buy` refuses when the account has no quick code yet (`hasPinCode`). You set one by paying once on the site with "save card".
- In v1 it pays voucher lines only. It refuses carts with event tickets (reservations that expire) or shipped goods (they need an address).
- `ThisIsNotMaxCard` means the club re-prices for a non-club card. That is shown and not paid.

Imperva lets the key login through from plain Node. Search is `GetSearchData`, then `GetCategoryProducts` for variants keyed by `barCode`; `GetCategoryById` leaves variants null. The voucher list (`purchaseHistory`) answers `data.variants`; asking for many years is slow, so the server asks for one.

Buying a voucher uses cart rows `{categoryId, quantity, variant}`, and `/order/purchase` with the quick code. Orders can be cancelled (`/order/cancel`) until `maxCancelDate`; the club first asks the member to accept a re-charge if the code turns out used, and a cancelled order still counts toward the monthly limit. Cancelling is not built.

**Deals** (a stream per club, like the Fid and Keepon apps, which keep their own curated lists rather than reading clubs live):
- בהצדעה and ביחד בשבילך: one call, `GET /home/getCategorySliderTagsAndCommercial`, returns the home page's themed sections ("מבצעי החודש- חדש על המדף", "אטרקציות לכל המשפחה", about 20) with about 600 categories, one offer each from its lowest price.
- פיס פלוס: the whole cached catalog, about 2,000 items, the category as the section.
- The card stores:
  - Cal and Diners: an empty search lists the whole store, about 1,000 and 800 items, in one page. There are no sections.
  - Isracard, Isracard TOP and Amex (STYLE): `/?page=category` links about 10 top categories ("חדש במועדון", "מזון", ...), and each category page lists all its items, about 550–900 per store. The cards carry their data on the link (TOP) or on a div inside it.
  - PowerCard (STYLE): read the same way. Its `/?page=category` redirects to the home page, whose menu links the categories.
  - Leumi: `/homepage` names the home category's sections ("בונוס לסופ"ש בלבד", "מומלץ וחדש באתר", ...), about 10 of them; each is read up to 3 pages of 50, about 700 items in all. A category lists a product's lowest price but the market price of its dearest option ("היכל הקרח": 54 against 400, where search says 80), so a Leumi deal's value comes only from its text ("בשווי 80 ₪").
  - Category pages are read one at a time.
- HOT: its home-page sections only (sliders and their categories), not the whole catalog: one request for a page of about 2 MB.
- Max has no listing: its open API only searches by words. Hitechzone's catalog is a whole electronics shop, too big to re-read.
- שלך's home page has only its category tree; listing products would take a call per category, which risks its bot wall, so it is left out.
- `deals.js` keeps, per club, the day each listed deal was first seen (`deals-seen.json` in the data folder). A club's first listing is the baseline (`first_seen: null`). A deal that drops off the list keeps its day for 30 days, so a partial listing doesn't make the rest new again; an empty listing is refused. The server re-reads every club that is ready (signed in, key not refused) and every card store every `CLUBS_DEALS_REFRESH_HOURS` (default 12, 1–168), starting a minute after start-up; each read of a Nofshonit club signs in with the key, so the default stays low. A listing is reused for a day; a `deals` call that reads one live waits at most 45 s per source, and the read finishes in the background.
- Not reachable: Isracard's benefits site and Amex's sit behind Cloudflare, Cal's and Diners' behind F5, Ashmoret's behind Cloudflare; Hever and Poalim Wonder need the member's own login.

**Vouchers** (`purchaseHistory`):
- `benefitStatusName` "Implemented" means issued, not used: unused vouchers valid for years say it too. "NotImplemented" is a booking not yet issued (`pending`).
- `dateOfRedim` is stamped minutes after the order, when the code is issued; a stamp more than 2 hours later is the redemption (`redeemed_on`), and makes a code `used`. A card load or a pass stays open after its first use.
- Attractions paid at a terminal carry the member's club card number (`getCurrentUser.cardNumber`) as their code: those rows are `type: member_card_load`, with no code. Hotels (`redimTypeId` 111) carry it too and are `type: booking`, with `check_in` (the club's expiry date) and `check_out` when the variant name states the stay ("25-26/12").
- `maxCancelDate` is the order date plus 14 days, even for a stay or a show that comes first, so `cancel_by` stops at the stay or show date. Shows have `eventDate`.
- An order's lines share `orderGuid` and each is priced on its own, so `orders` sums them. On שלך an order is one row of the order list, and an order of several with a code each has its quantity and price split over the codes.
- Balances: the clubs report none for codes from other issuers, and none of the issuers checked answers without a CAPTCHA, an SMS code or a login (Carrefour and POWER GIFT through Multipass; 10bis codes are single-use; רולדין vouchers are one item). Those rows carry `balance_known: false` and a `balance_reason`.
- Shared for every club (`tidyVouchers`): a past `valid_until` or event date makes a row `expired`, a zero balance `used`; identical rows merge with their quantity; by default only `issued`, `partly_used` and `pending` come back.

**Cart** (the site's own calls, read from its script): `GET /shoppingBasket/getCart`; `POST /shoppingBasket/add` adds to a line's quantity; `POST /shoppingBasket/update {barCode, quantity}` sets it; `POST /shoppingBasket/remove?barcode=` drops a variant line. `POST /shoppingBasket/removeByCategory?categoryNumber=` drops an event's tickets; it is used only when the user removes that line by its `line_id`, and is untested.
- `buy` with `only` (the default) removes the other lines first, then re-reads the cart and makes a pay link only if the item is alone in it. It refuses, changing nothing, when the cart holds event seats or shipped goods.
- The club can end a session before the server's 15 minutes (a sign-in elsewhere): a 401 makes the key sign in again and the call is retried once. `/order/purchase` is never retried.

## Pais Plus and שלך

Both run on **Finiti's** club platform: a React app over Laravel JSON on the site itself (`POST /member/...`), an `XSRF-TOKEN` cookie sent back as `X-XSRF-TOKEN`, and Google's invisible captcha (v3) on every sign-in step. `src/sources/finiti.js` builds both; Pais only searches.

- **Pais catalog.** A category that fails (fetch error, timeout, non-2xx, or cards that no longer parse) keeps its earlier items; one that loads with products but without an item drops it. A page with no products at all may be a block or error page: where the category had items, it keeps them until the page is still empty 20 or more hours later, with no read that had products between (`empty` in the file holds since when; a failed read neither counts nor resets). A crawl that reads no item leaves the file as it is. `pais.json` is replaced atomically (temporary file, then rename), and a failed crawl is retried at most hourly. `refreshed` is when the oldest item was last read, `checked` when the file was last written.
- **Search.** Pais: the daily crawl of its category pages (its `/search` errors). שלך: `POST /search {value}`, which answers signed out with `club_price` and `market_price`.
- **Sign-in (שלך).** On `/login`: ID, then the SMS code. Both steps run inside the club's page in Chromium, because each needs a captcha token (`grecaptcha.execute(key, {action: "login"})`): `/member/password-recovery {id_number, otp_method: 1}` then `/member/otp-validate {otp}`. The session cookies are then used from plain Node and checked with `/member/info`. The session cookie lasts 30 idle minutes; with `CLUBS_KEEP_SIGNED_IN=1` the server saves the cookies (`/data/yours-session.json`, mode 600) and calls `/member/keep-alive` every 10 minutes, as the site does. Without it a restart signs out.
- **Pais refuses the server's sign-in.** `/member/login` answers `status_code 1`, "לא ניתן להתחבר לאתר בזמן זה", to the server's browser for any ID, a made-up one included, while a phone or a fresh incognito Chrome on the same connection gets the SMS (and "code sent" even for a made-up ID). So the refusal comes before the ID is looked up, from how the browser is driven: headless or headed, typed or filled, the answer was the same. Pais is therefore search-only here, and `buy` hands back the product page.
- **Buying.** There is no cart. `buy` checks the product (`POST /product/<id> {sale: "-2"}` gives the price lines) and remembers the pick. The club price (`club_price`) holds while both the member's monthly balance (`available_eligibilities_number`) and the product's own monthly limit (`eligibility_sale_limit_period_quantity`, minus this month's orders of it) last; units past that cost `discounted_price`, so the quote adds both. The order is created only when you submit the pay page (`/member/eligibility/check` with `only_check_eligibility: "N"`). It is refused if the club's total differs, then charged once with the saved card the user picks on the pay page (`/member/fop/get` lists them; `digits` is the last 4) and its CVV (`/member/fop/order/pay {card_id, cvv, order_id, redirect_url: "threeDSecure"}`). `status_code` 0 is paid; 200 means the bank wants 3-D Secure, which is left to the site. Products that ship, pick seats, or pay in the club's own frame (`checkout_type_id` 2, 3, 5) are left to the site.
- **Vouchers.** `/member/orders/<page>` (20 a page) lists paid orders; open and partly used ones (`marketing_status_id` 1, 3) carry their codes, CVV, expiry and balance in `/member/order/<id>` → `codes`.

## Next

1. **Multi-shop vouchers** (gift cards accepted at many shops) count for the shop you asked about only when it is on the card's list.
