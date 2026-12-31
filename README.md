# Israeli Clubs MCP

Lets an AI assistant find the cheapest way to buy something through Israeli consumer clubs and credit-card voucher stores, and buy the offer you pick after you approve it on a one-time pay page.
Unofficial. Not affiliated with any club, card company or store.

[![CI](https://github.com/enudler/il-clubs-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/enudler/il-clubs-mcp/actions/workflows/ci.yml)

**One server is for one person.** It has one access token and one saved sign-in per club, and cannot tell users apart. Anyone else runs their own copy.

## What it does

- Searches every source at once, in Hebrew or English, and ranks the offers by how well they match, then by saving and price.
- Buys on three clubs: it fills your cart and returns a one-time pay link, where you type the club's code yourself. Off unless you turn it on.
- Lists the vouchers you bought on those clubs, and the gift cards you add by hand, and can remind you on Telegram before they expire.

Example prompts:
- "What's the cheapest way to get a 200 ₪ Wolt voucher?"
- "Two Cinema City tickets for this weekend, cheapest club."
- "Buy the בהצדעה 10bis voucher." (you get a pay link)
- "Which of my club vouchers still have a balance?"

## What works per club

✅ works · ❌ not supported (buy on the club's own site)

| Club or store | Search | Deals | Sign-in | Cart and pay here | Your vouchers and orders |
|---|:-:|:-:|---|---|:-:|
| בהצדעה (`behatsdaa`) | ✅ needs sign-in | ✅ needs sign-in | SMS once, then a key of the server's own | ✅ 5-digit quick code | ✅ |
| ביחד בשבילך (`beyachad`) | ✅ needs sign-in | ✅ needs sign-in | SMS once, then a key of the server's own | ✅ 5-digit quick code ¹ | ✅ |
| שלך (`yours`) | ✅ | ❌ | SMS | ✅ saved card + CVV | ✅ |
| פיס פלוס (`pais`) | ✅ daily catalog | ✅ | ❌ the club refuses automated sign-ins | ❌ | ❌ |
| הייטקזון (`htzone`) | ✅ ² | ❌ | ❌ | ❌ | ❌ |
| max (`max`) | ✅ | ❌ | ❌ | ❌ | ❌ |
| כאל (`cal`) | ✅ | ✅ | ❌ | ❌ | ❌ |
| דיינרס (`diners`) | ✅ | ✅ | ❌ | ❌ | ❌ |
| לאומי בונוס (`leumi`) | ✅ | ✅ | ❌ | ❌ | ❌ |
| מועדון הוט (`hot`) | ✅ ³ | ✅ | ❌ | ❌ | ❌ |
| ישראכרט (`isracard`) | ✅ | ✅ | ❌ | ❌ | ❌ |
| ישראכרט TOP (`isracardtop`) | ✅ | ✅ | ❌ | ❌ | ❌ |
| אמריקן אקספרס (`amex`) | ✅ | ✅ | ❌ | ❌ | ❌ |
| PowerCard (`powercard`) | ✅ ⁴ | ✅ | ❌ | ❌ | ❌ |

1. Uses the same code as בהצדעה, but has not been tried with a real payment.
2. Member-only prices show as unknown.
3. הוטיותר prices are for HOT card spenders and show as `bonus_pay`.
4. Buying on PowerCard may need a PowerCard card.

On the three clubs with a sign-in, paying works only with `CLUBS_ALLOW_PAY=1`, and only for vouchers: event seats and shipped goods are left to the club's site. Cards and vouchers from anywhere else can be [added by hand](#your-own-gift-cards).

**Not supported at all:** חבר, פועלים Wonder, אשמורת, and the separate benefits sites of ישראכרט and אמריקן אקספרס (their voucher stores above are supported). To add one, see [ADDING_A_CLUB.md](ADDING_A_CLUB.md).

## Install

| Mode | Runs on | Good for |
|---|---|---|
| Local | your computer, started by your AI app (stdio) | searching, deals and your own vouchers; no club sign-in or paying |
| Hosted | your own Docker server (HTTP, bearer token) | everything |

Run it from a home connection: some clubs block datacenter addresses.

### Local

Needs Node.js 22 or newer.

    git clone https://github.com/enudler/il-clubs-mcp && cd il-clubs-mcp && npm install
    claude mcp add il-clubs -e DATA_DIR="$HOME/.il-clubs" -- node "$PWD/src/index.js"

### Hosted

> **Warning:** the `/login`, `/pay` and `/vouchers` pages have **no login of their own**. Keep them on localhost, as `compose.yaml` does, or behind an access proxy that admits only you. See [SECURITY.md](SECURITY.md).

```bash
mkdir il-clubs-mcp && cd il-clubs-mcp
curl -fsSLO https://raw.githubusercontent.com/enudler/il-clubs-mcp/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/enudler/il-clubs-mcp/main/.env.example
chmod 600 .env        # then set MCP_AUTH_TOKEN, e.g. from: openssl rand -hex 24
docker compose up -d
claude mcp add --transport http il-clubs http://localhost:3000/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

- Sign in to your clubs at `http://localhost:8080/login`. On a remote server, reach both ports through SSH: `ssh -L 8080:localhost:8080 -L 3000:localhost:3000 <server>`.
- Update with `docker compose pull && docker compose up -d`.
- The published image is linux/amd64. On ARM, or to build it yourself, run `docker compose up -d --build` in a clone.

**Behind Traefik:** in a clone, `cp .env.example .env && chmod 600 .env`, set `MCP_AUTH_TOKEN` and `CLUBS_PAY_DOMAIN`, then `docker compose -f compose.traefik.yaml up -d`. It joins an external `proxy-network` and publishes no ports: put an MCP gateway in front of port 3000 and an access proxy that admits only you in front of the pages.

## Sign in

- **בהצדעה, ביחד בשבילך:** on `/login`, type your ID, then the SMS code. The server registers a key of its own with the club, like the app's Face ID, and signs in with it from then on. The club allows one such key, so turning on Face ID in the club's app replaces it; then sign in here again.
- **שלך:** the same steps. The session lasts as long as the club keeps it; `CLUBS_KEEP_SIGNED_IN=1` keeps it alive.

Never type IDs, SMS codes or payment codes in the chat. Use the pages.

## Paying

Set `CLUBS_ALLOW_PAY=1`. `buy` returns a link to a page that shows every line and the total; you type the club's 5-digit quick code, or your saved card's CVV (שלך), and press pay.

- A link works once, for 10 minutes. A newer link for the same club replaces it.
- If the cart changed since the link was made, nothing is paid.
- Orders and days are capped, and five refused payments stop a club until the next day.
- If the club's answer is unclear, the page says so: check your vouchers before trying again.

## Your own gift cards

Tell the assistant about a gift card from anywhere: the shop, a title, and if you know them the value, balance and expiry. After using it, say how much. To keep its code or CVV, type them on `/vouchers` (hosted), never in the chat. They are stored **in plain text**; see [SECURITY.md](SECURITY.md) for what that means, and for backups.

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `MCP_TRANSPORT` | `stdio` | `http` runs the hosted server. The Docker image sets it. |
| `HOST` | `127.0.0.1` | Address both ports listen on. `0.0.0.0` in Docker. |
| `PORT` | `3000` | MCP port. |
| `PAY_PORT` | `8080` | Port of the login and pay pages. |
| `MCP_AUTH_TOKEN` | none | Required in http mode (16+ characters). Send it as `Authorization: Bearer <token>`. |
| `CLUBS_PAY_DOMAIN` | none | `compose.traefik.yaml` only: the pages' host name, which it turns into `CLUBS_PAY_URL`. |
| `CLUBS_PAY_URL` | none | The pages' public address. Without it there are no pages: no sign-in and no paying. `compose.yaml` defaults it to `http://localhost:8080`. |
| `CLUBS_ALLOW_PAY` | off | `1` turns on paying through the pay page. |
| `CLUBS_MAX_ORDER_ILS` | `300` | Largest single payment. |
| `CLUBS_MAX_DAY_ILS` | `600` | Most paid in one day (Israel time), including payments with an unknown outcome. Kept in `spent.json` in `DATA_DIR`; if that file is damaged or can't be written, nothing is paid. |
| `CLUBS_KEEP_SIGNED_IN` | off | `1` saves the שלך session in the data folder and keeps it alive every 10 minutes. |
| `CLUBS_DEALS_REFRESH_HOURS` | `12` | How often (1–168) the server re-reads the deals of each signed-in club and each card store, so `deals` can say what is new. `0` turns it off; `deals` then reads a club when asked. |
| `TELEGRAM_BOT_TOKEN` | none | Hosted mode only. With `TELEGRAM_CHAT_ID`, turns on the daily Telegram reminder about vouchers, tickets and bookings about to expire. |
| `TELEGRAM_CHAT_ID` | none | Hosted mode only. The chat the reminder goes to. |
| `CLUBS_REMINDER_DAYS` | `14,3` | Hosted mode only. Days before expiry to remind, each voucher once per number (0–365). |
| `CLUBS_REMINDER_HOUR` | `9` | Hosted mode only. Hour of the daily check (0–23), Israel time. |
| `DATA_DIR` | `data` | Where the server keeps its files (see [SECURITY.md](SECURITY.md)). `/data` in Docker. |

## Tools

| Tool | What it does | Changes anything? |
|---|---|---|
| `find_offers` | Searches every source and ranks the offers. `min_match` (`brand`, `title`, `any`) sets how closely an offer must name the search. | No |
| `status` | Which sources are ready, a live check of each club session (`ok`, `signed_out`, `expired`, `blocked`, `error`), and the sign-in page link. | No |
| `get_cart` | Your live cart on a club, line by line. | No |
| `remove_from_cart` | Removes a cart line or lowers its quantity. | Changes your club cart |
| `clear_cart` | Empties a club cart. Event seats and shipped goods stay; remove those by line. | Changes your club cart |
| `buy` | Puts an offer in your club cart and returns a one-time pay link, or the page to buy on. By default it first removes the rest of the cart, so the link pays that item alone (`only: false` keeps the rest). With only `source`, re-links the cart as it is. | Changes your club cart (בהצדעה, ביחד בשבילך). Paying happens only on the pay page |
| `my_vouchers` | Vouchers you bought on a club in the last year, and the ones you added by hand: club codes (never a CVV), value, expiry and status (`issued`, `partly_used`, `pending`, `used`, `expired`, `cancelled`). `status` is `open` (default), `used` or `all`; filters by `since`/`until`, `expiring_within_days` and `brand`. Identical rows are merged with their quantity. | No |
| `expiring` | Open vouchers, tickets and bookings due within `days` (default 30), soonest first, without their codes, hand-added ones included. | No |
| `add_voucher` | Adds a gift card or voucher of your own. | Changes your own list |
| `update_voucher` | Changes one you added, or lowers its balance by what you spent. | Changes your own list |
| `remove_voucher` | Removes one you added, with its saved code. | Changes your own list |
| `deals` | Each club's and card store's deals as it lists them now, without a search: the home-page sections of בהצדעה, ביחד בשבילך, Leumi and HOT, the categories of the Isracard, Isracard TOP, Amex and PowerCard stores, the whole catalog of Pais, Cal and Diners. Says which are new (first seen within `days`), filters by `section`. | No |
| `orders` | What you bought and paid since a date (default 30 days), one row per order, with totals per club. | No |
| `order_status` | What became of a pay link (waiting, paid, not paid, unknown, expired), and the new vouchers once paid. | No |

## Security and privacy

- Searches and purchases go from your server to each club's website with your account. SMS sign-in runs Google's reCAPTCHA in the server's browser, as the club's own site does. With the Telegram reminder on, club names, voucher titles, quantities, values and dates go to Telegram, never codes.
- Your assistant sees offer text written by others, and your club voucher codes (never a CVV). No password, SMS code or payment code is stored.

Details, and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## Development

    npm install
    npm test                                 # offline
    node src/index.js find שופרסל             # one live search from the command line
    node src/index.js refresh                # re-crawl the Pais Plus catalog

To add a club or store, see [ADDING_A_CLUB.md](ADDING_A_CLUB.md). Before a pull request, read [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as [SECURITY.md](SECURITY.md) says.

## License

MIT. Unofficial; not affiliated with any club, card company or store.
