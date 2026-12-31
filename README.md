# Israeli Clubs MCP

Lets an AI assistant find the cheapest way to buy something through Israeli consumer clubs and credit-card voucher stores, and buy the offer you pick after you approve it on a one-time pay page.
Unofficial. Not affiliated with any club, card company or store.

[![CI](https://github.com/enudler/il-clubs-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/enudler/il-clubs-mcp/actions/workflows/ci.yml)

## What it does

- Searches every source at once for a shop, product or voucher, in Hebrew or English. It keeps the offers that name what you searched for, best match first, then by saving (`1 - pay/gets` when the face value is known), then by price. A source that fails or is signed out is listed under `skipped`. When the Pais Plus catalog holds prices more than 3 days old, `warnings` gives its date, `status` shows the same note under `catalog`, and `deals` puts it in the Pais entry as `warning`. `bonus_pay` is a price with a condition, stated in `bonus_condition`: Leumi's monthly bonus, HOT's הוטיותר tier for card spenders (`pay` is then unknown), or a Hitechzone status discount (estimated from the value). Such prices don't change the order; those that beat what everyone pays are listed under `best_if_you_qualify`, and `max_pay` counts them. A percent-only discount with no condition ranks as a saving. An identical voucher from several stores is one offer with all the links. At most 12 offers per source and 40 in all are shown; `left_out` and `source_limits` say what was cut.
- When no title or brand has the words you typed, corrects one typo in a known shop name ("מקדונלס" → "מקדונלדס") and says which name it searched.
- Reads the terms out of each offer's text (weekend, holidays, valid days, tickets per package and price per person, sold out, extra fees), and on בהצדעה and ביחד בשבילך how much of the monthly limit you have left.
- Buys from the clubs you sign in to: it puts the offer in your club cart and returns a one-time pay link. You check the cart and type the club's payment code on that page, never in the chat. Paying is off unless the server sets `CLUBS_ALLOW_PAY=1`.
- Lists the vouchers you bought on those clubs, with codes, value, balance and expiry.
- Keeps the gift cards and vouchers you add by hand (from work, friends, a card company) and lists them next to the club ones. See [Your own gift cards](#your-own-gift-cards).
- Everywhere else, `buy` returns the offer's page and you buy on the site.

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

Example prompts:
- "What's the cheapest way to get a 200 ₪ Wolt voucher?"
- "Two Cinema City tickets for this weekend, cheapest club."
- "Buy the בהצדעה 10bis voucher." (you get a pay link)
- "Which of my club vouchers still have a balance?"

See [DESIGN.md](DESIGN.md) for how each source works.

## How it runs

| Mode | Runs on | Transport | Use it when |
|---|---|---|---|
| Local | your computer, started by your AI app | stdio | searching only: no sign-in or pay pages |
| Hosted | a server you run (Docker) | Streamable HTTP at `/mcp`, bearer token | signing in to clubs and buying |

Hosted mode also serves three pages on a second port: `/login` (sign in to a club), `/pay/<id>` (approve one payment) and `/vouchers` (the codes of your own gift cards). They have no login of their own, so keep them on localhost or behind an access proxy that admits only you.

Run it from a home connection: some clubs block datacenter addresses.

## Install

### Local (stdio)

Requirements: Node.js 22 or newer.

    git clone https://github.com/enudler/il-clubs-mcp && cd il-clubs-mcp && npm install
    claude mcp add il-clubs -- node "$PWD/src/index.js"

`npm install -g .` in the clone also puts the server on your PATH as `il-clubs-mcp`. `DATA_DIR` defaults to `./data` under whatever directory the app starts in, so give it an absolute path (see [Your own gift cards](#your-own-gift-cards)).

### Hosted (Docker)

> **Warning:** `/login`, `/pay` and `/vouchers` have **no built-in authentication**. Keep them on localhost only, as `compose.yaml` does, or behind an access proxy that admits only you. Never change the port binding to `0.0.0.0` without one. Other users and processes on the same machine can reach localhost. See [SECURITY.md](SECURITY.md).

No clone needed; CI publishes the image as `ghcr.io/enudler/il-clubs-mcp:latest`:

```bash
mkdir il-clubs-mcp && cd il-clubs-mcp
curl -fsSLO https://raw.githubusercontent.com/enudler/il-clubs-mcp/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/enudler/il-clubs-mcp/main/.env.example
chmod 600 .env        # then set MCP_AUTH_TOKEN
docker compose up -d  # pulls ghcr.io/enudler/il-clubs-mcp:latest
```

- MCP is at `http://localhost:3000/mcp`; send `MCP_AUTH_TOKEN` as a bearer token.
- The pages are at `http://localhost:8080/login`. Use `localhost`, not `127.0.0.1`: the pages refuse a form post (403) from any address but `CLUBS_PAY_URL`'s.
- On a remote server, reach them through SSH: `ssh -L 8080:localhost:8080 <server>` (add `-L 3000:localhost:3000` for MCP).
- If port 3000 or 8080 is taken, change the host port (the number after `127.0.0.1:`) in `compose.yaml`. For 8080, set `CLUBS_PAY_URL` in `.env` to match.
- Update with `docker compose pull && docker compose up -d`.

To build the image yourself, run `docker compose up -d --build` in a clone. Do this on ARM too: the published image is linux/amd64 only. Building needs the clone, and a locally built image is reused until the next `docker compose pull`.

#### Behind Traefik

`compose.traefik.yaml` joins an external Docker network (`proxy-network`) and labels the pages for Traefik on `CLUBS_PAY_DOMAIN`. Change both to match your proxy, and put an access proxy that admits only you in front of the pages. It publishes no ports: put an MCP gateway on the same network in front of port 3000, and give it `MCP_AUTH_TOKEN`. In a clone:

```bash
cp .env.example .env         # set MCP_AUTH_TOKEN and CLUBS_PAY_DOMAIN
docker compose -f compose.traefik.yaml up -d
```

Or put `COMPOSE_FILE=compose.traefik.yaml` in `.env`, so that every `docker compose` command here (the backup ones too) uses it unchanged. Add `--build` to `up` to build from the clone instead of pulling the image.

> **Upgrading an existing install:** the Traefik setup moved from `compose.yaml` to `compose.traefik.yaml`. Set `COMPOSE_FILE=compose.traefik.yaml` in `.env` **before** the next `docker compose up`, or the server leaves `proxy-network` and loses its Traefik route.

The image carries Chromium (about 1 GB): a club's SMS sign-in runs in the club's own page, because the club puts a captcha on it.
Chromium runs on a virtual screen (Xvfb) in the container, and the container runs as the `node` user, keeping its data in the `/data` volume.

## Sign in

בהצדעה and ביחד בשבילך need the sign-in to search; the other sources search signed out. Buying and `my_vouchers` need the club account. The `status` tool returns `login_url`.

- **בהצדעה, ביחד בשבילך:** on `/login` you type your ID, the club sends an SMS, you type the code. The server then registers a key of its own with the club (like the phone app's Face ID) and signs in with it from then on. It saves the key only if a login with it works. The club allows one such key per member, so turning Face ID on in the club's app replaces the server's key; then sign in here again.
- **שלך:** the same ID and SMS steps. The session lasts as long as the club keeps it. With `CLUBS_KEEP_SIGNED_IN=1` the server saves it and keeps it alive.

Never type IDs, SMS codes or payment codes in the chat. Use the pages.

## Paying

`buy` reads the cart back from the club and returns a link to a page that shows every line and the total.
You type the club's 5-digit quick code (בהצדעה, ביחד בשבילך) or the saved card's CVV (שלך) and press pay. The server sends it to the club for that one payment and keeps it nowhere.

- A link works once, for 10 minutes (`expires_at`), whatever the outcome. A double press pays once; a second press or a reload shows how the payment went.
- The page can remove a cart line before paying; the link then pays the cart as the club holds it after that.
- If the cart changed after the link was made, nothing is paid.
- `CLUBS_MAX_ORDER_ILS` and `CLUBS_MAX_DAY_ILS` cap each order and each day. Unset or empty means the default; a value that is not a number of 0 or more (for example `300 ILS` or `Infinity`) refuses every payment and names the setting.
- When the outcome is unknown (a timeout), the page says to check `my_vouchers` before trying again. It never retries by itself.

## Your own gift cards

Tell the assistant about a gift card or voucher: the shop or issuer, a title, and if you know them the value, balance, expiry date and a note. It appears in `my_vouchers` and `expiring` (and in the Telegram reminder), marked `added_by_hand`. After using part of it, say how much, and the balance goes down. Amounts are in ILS.

The code and CVV are optional. **Never type them in the chat.** Type and read them on `/vouchers` on the hosted server. The assistant only learns that a code is saved. Before the first use, make sure your access proxy covers `/vouchers`.

The code is saved **in plain text** in `own-vouchers.json` (mode `0600`) in the data folder. This does not protect it from:
- root, the Docker host's administrator, or anything running as the server's user (including an AI agent with a shell on the same machine, in a local install);
- a stolen disk, volume snapshot or backup;
- anyone your access proxy lets in, or who reaches port 8080 directly (other users and processes on the same machine in the default setup; other containers on `proxy-network` in the Traefik setup);
- a compromised browser or device.

Use one server per data folder: two processes writing at once can lose a change. For a local install, give an absolute data folder, or the file lands in whatever directory the app starts in (and codes still need the hosted server):

    claude mcp add il-clubs -e DATA_DIR="$HOME/.il-clubs" -- node "$PWD/src/index.js"

Back up, restore and delete (hosted):

```bash
# back up to your home folder, outside the checkout (holds the codes: keep it as you would the cards)
# mktemp makes the file with mode 0600; a failed run leaves the last good backup as it was
t=$(mktemp ~/own-vouchers.backup.XXXXXX) && docker compose exec -T il-clubs-mcp cat /data/own-vouchers.json > "$t" && mv "$t" ~/own-vouchers.backup.json || { rm -f "$t"; false; }
# restore (writes as the server's user; docker compose cp would leave the wrong owner)
docker compose exec -T il-clubs-mcp sh -c 'umask 077; cat > /data/own-vouchers.json' < ~/own-vouchers.backup.json
# delete all hand-added vouchers and codes
docker compose exec il-clubs-mcp sh -c 'rm -f /data/own-vouchers.json /data/own-vouchers.json.tmp'
```

`docker compose down -v` deletes the whole volume, club sign-ins included. A removed voucher can still be in old backups, snapshots and disk blocks.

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
| `DATA_DIR` | `data` | Where keys, sessions and the Pais catalog cache live. `/data` in Docker. |

Risky switches, both off by default:
- `CLUBS_ALLOW_PAY=1` lets a pay link charge your club card. Each payment still needs the code you type on the page.
- `CLUBS_KEEP_SIGNED_IN=1` keeps a club session on disk and alive for as long as the club allows.

## Tools

| Tool | What it does | Changes anything? |
|---|---|---|
| `find_offers` | Searches every source and ranks the offers. `min_match` (`brand`, `title`, `any`) sets how closely an offer must name the search. | No |
| `status` | Which sources are ready, a live check of each club session (`ok`, `signed_out`, `expired`, `blocked`, `error`), and the sign-in page link. | No |
| `get_cart` | Your live cart on a club, line by line. | No |
| `remove_from_cart` | Removes a cart line or lowers its quantity. | Changes your club cart |
| `clear_cart` | Empties a club cart. Event seats and shipped goods stay; remove those by line. | Changes your club cart |
| `buy` | Puts an offer in your club cart and returns a one-time pay link, or the page to buy on. By default it first removes the rest of the cart, so the link pays that item alone (`only: false` keeps the rest). With only `source`, re-links the cart as it is. | Changes your club cart (בהצדעה, ביחד בשבילך). Paying happens only on the pay page |
| `my_vouchers` | Vouchers you bought on a club in the last year, and the ones you added by hand: codes (club ones only), value, expiry and status (`issued`, `partly_used`, `pending`, `used`, `expired`, `cancelled`). `status` is `open` (default), `used` or `all`; filters by `since`/`until`, `expiring_within_days` and `brand`. Identical rows are merged with their quantity. | No |
| `expiring` | Open vouchers, tickets and bookings due within `days` (default 30), soonest first, without their codes, hand-added ones included. | No |
| `add_voucher` | Adds a gift card or voucher of your own. | Changes your own list |
| `update_voucher` | Changes one you added, or lowers its balance by what you spent. | Changes your own list |
| `remove_voucher` | Removes one you added, with its saved code. | Changes your own list |
| `deals` | Each club's and card store's deals as it lists them now, without a search: the home-page sections of בהצדעה, ביחד בשבילך, Leumi and HOT, the categories of the Isracard, Isracard TOP, Amex and PowerCard stores, the whole catalog of Pais, Cal and Diners. Says which are new (first seen within `days`), filters by `section`. | No |
| `orders` | What you bought and paid since a date (default 30 days), one row per order, with totals per club. | No |
| `order_status` | What became of a pay link (waiting, paid, not paid, unknown, expired), and the new vouchers once paid. | No |

## Security and privacy

- Searches and purchases go from the server to each club's own website with your account. Nothing is sent to anyone else, unless you set up the Telegram reminder: then club names, voucher titles, quantities, values and dates go to Telegram (never codes or CVVs).
- The data volume keeps, with file mode `0600`:
  - `behatsdaa.json` and `beyachad.json`: your ID and the server's private key for that club.
  - `yours-session.json`, only with `CLUBS_KEEP_SIGNED_IN=1`: the שלך session cookies.
  - `own-vouchers.json`: the vouchers you added by hand, with any code or CVV you saved, in plain text (see [Your own gift cards](#your-own-gift-cards)).
  - `reminder.json`, only with the Telegram reminder: the day of the last check, and hashes and dates of the vouchers already announced.
  - `<club>-login.png`: a screenshot of the club's page after a failed sign-in, for debugging.
  - `spent.json`: today's date and the total paid. Signing out does not delete it.

  Protect the volume like a password file. Signing out on `/login` deletes that club's file.
- The data volume also keeps two plain files with nothing about you: `pais.json`, the Pais catalog cache (a category that fails to load keeps its earlier items, and one that turns up empty keeps them for about a day more), and `deals-seen.json`, the day each club deal was first seen.
- No password, SMS code or payment code is stored or logged. Payment codes go only to the club, for one payment.
- Paying is off unless `CLUBS_ALLOW_PAY=1`, and capped per order and per day. The assistant can fill a cart, but only you can complete a payment.
- The pages send a strict Content-Security-Policy, refuse cross-origin form posts, and have no login of their own. Keep them on localhost or behind an access proxy that admits only you.
- Offer titles and club messages are passed to the assistant as they are; treat them as untrusted text.

## Development

    npm install
    npm test                                 # offline
    node src/index.js find שופרסל             # one live search from the command line
    node src/index.js refresh                # re-crawl the Pais Plus catalog

To add a club or store, see [ADDING_A_CLUB.md](ADDING_A_CLUB.md). Before a pull request, read [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as [SECURITY.md](SECURITY.md) says.

## License

MIT. Unofficial; not affiliated with any club, card company or store.
