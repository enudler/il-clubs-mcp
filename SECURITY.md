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
- screenshots of a club's page after a failed sign-in.

Treat it and its backups like a password file. Keep it out of git and out of images, and use one server per folder.

## Put the pages behind a login

`/login`, `/pay/<id>` and `/vouchers` have **no authentication of their own**. Keep them reachable on localhost only, as `compose.yaml` does, or behind an authenticating proxy that covers all three paths and admits only you. Never publish port 8080 on `0.0.0.0` without one. Use Docker Engine 28.0 or newer: older versions could let other hosts on the same network segment reach a port published on `127.0.0.1`.

Localhost is not a login: other users and processes on the same machine can reach it. The pages also don't check the `Host` header, so a malicious website open in a browser on that machine could in theory read them through DNS rebinding (names and voucher titles). On a shared machine, or one you browse from, an authenticating proxy is safer.

## Token and switches

- `/mcp` needs `MCP_AUTH_TOKEN` (16 or more characters) as `Authorization: Bearer <token>`. Generate one with `openssl rand -hex 24`. To rotate it, change it in `.env`, run `docker compose up -d`, and give your MCP client the new one.
- `CLUBS_ALLOW_PAY` (paying through the pay page) and `CLUBS_KEEP_SIGNED_IN` (keeping a club session on disk) are off by default. Turn them on only if you need them.
