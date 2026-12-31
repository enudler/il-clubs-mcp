# Security

## Reporting a vulnerability

Report it privately through GitHub: [Report a vulnerability](https://github.com/enudler/il-clubs-mcp/security/advisories/new). Don't open a public issue for it.

Never include IDs, card or voucher codes, CVVs, cookies or tokens, in a report or anywhere else. Use made-up ones to show the problem.

## Supported versions

Only the latest `main`, and the `latest` image built from it.

## Protect `DATA_DIR`

The data folder (`/data`, the `clubs-data` volume in Docker) can hold:

- your ID and the server's private key for a club;
- a club's session cookies, with `CLUBS_KEEP_SIGNED_IN=1`;
- the codes and CVVs of the vouchers you added by hand, **in plain text**;
- screenshots of a club's page after a failed sign-in;
- the day's paid total and refused payments, the deals already seen and the vouchers already reminded about.

Files with secrets are mode `0600`. Treat the folder and its backups like a password file, keep it out of git and images, and use one server per folder.

Signing out on `/login` deletes the club's file here. It does **not** revoke the key the club holds for בהצדעה or ביחד בשבילך, so a copy in an old backup keeps working. To revoke it, turn on Face ID in the club's app, which replaces the key.

## Hand-added vouchers

Their codes are **not** protected from root or the Docker host's administrator, anything running as the server's user (an AI agent with a shell on the same machine, in a local install), a stolen disk or backup, or anyone who reaches port 8080.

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


## Put the pages behind a login

`/login`, `/pay/<id>` and `/vouchers` have **no authentication of their own**. Keep them reachable on localhost only, as `compose.yaml` does, or behind an authenticating proxy that covers all three paths and admits only you. Never publish port 8080 on `0.0.0.0` without one. Use Docker Engine 28.0 or newer: older versions could let other hosts on the same network segment reach a port published on `127.0.0.1`.

Localhost is not a login: other users and processes on the same machine can reach it. The pages answer only requests addressed to `CLUBS_PAY_URL`'s host or to localhost, which stops DNS rebinding.

## Token and switches

- `/mcp` needs `MCP_AUTH_TOKEN` (16 or more characters) as `Authorization: Bearer <token>`. Generate one with `openssl rand -hex 24`. To rotate it, change it in `.env`, run `docker compose up -d`, and give your MCP client the new one.
- `CLUBS_ALLOW_PAY` (paying through the pay page) and `CLUBS_KEEP_SIGNED_IN` (keeping a club session on disk) are off by default. Turn them on only if you need them.

## Payments

- Only the pay page charges, after someone types the club's code there. Anything that can reach port 8080 and holds a code can pay.
- One live link and one charge at a time per club. Five refused payments stop that club until the next day. Each order and each day are capped.
- When a club's answer to a charge is unclear, the outcome is reported as unknown and stays counted toward the day's cap. It is never retried.

## Text from clubs and shops

Offer titles, details and club messages reach your assistant. The tools tell it to treat them as data, but that is no guarantee against prompt injection. The assistant can change your club carts, edit hand-added vouchers, and read club voucher codes (never a CVV). Don't give the same session tools that could send those codes elsewhere if you don't need them.

## The sign-in browser

Chromium gets none of the server's tokens. Outside a container it runs with its sandbox; in Docker it runs without one, and the container (non-root, no capabilities) is the boundary.
