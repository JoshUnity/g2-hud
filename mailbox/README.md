# Vault mailbox relay

The relay lets the store build of Answers (on the phone) and the Obsidian plugin trade notes with no server of the user's own. It is a Cloudflare Worker with one SQLite-backed Durable Object for each room. The client, the crypto and the HTTP API are in `src/core/mailbox.ts`. This folder is the service only.

## What it stores, and what it cannot see

A room is one pairing code. For each room the relay keeps:

- the SHA-256 of the room's bearer secret (the first call claims the room);
- one sealed index (up to 25 MiB), stored in 4 MiB chunks;
- up to 200 sealed inbox notes (up to 1 MiB each), each with a random id, its size and the time it arrived;
- the time the room was last used (updated at most once a day).

Every blob is AES-GCM sealed on the device with a key derived from the pairing code. The relay never gets the code or the key. So it cannot read note text, paths, the vault name or the index. It sees only the room id (a hash of the code), the blob sizes, the times and the request rate.

The relay's own log has one line for each request: method, route kind, status and the first 6 characters of the room id. It never logs the bearer, a body or an IP address. Workers invocation logs (`observability`) are off in `wrangler.toml` because they would record whole URLs.

## API

The table is in the header of `src/core/mailbox.ts`. The relay adds these rules:

| Rule | Answer |
|---|---|
| Room id is not `^[0-9a-f]{32}$`, note id is not `[A-Za-z0-9_-]{1,64}` | 400 |
| No `Authorization: Bearer …` | 401 |
| Room claimed by another bearer (constant-time compare of the SHA-256) | 403 |
| Unknown path / method not allowed | 404 / 405 (`Allow` header) |
| Body is not a sealed blob (shorter than 29 bytes or first byte is not `1`) | 400 |
| Index over 25 MiB, note over 1 MiB (`Content-Length` or counted while reading) | 413 |
| Inbox already holds 200 notes | **429** with `Retry-After: 300` |
| Rate limit: 120 calls at once, then 1 per second per room (a PUT of the index costs 10) | 429 with `Retry-After` |
| Storage error, for example a daily free-plan limit | 503 with `Retry-After: 60` |
| `DELETE /v1/rooms/{room}` (extra, not used by the client yet) | 204, the room is wiped and can be claimed again |
| `GET /healthz` | 200 `ok` |

A full inbox gets 429, not 413. The client reads 429 as "wait and try again", which is right: the plugin will drain the inbox. With 413 the client says the note is too big, so the app could drop a note that is fine.

`DELETE /v1/rooms/{room}/inbox/{id}` answers 204 even when the note is already gone. Calls with the wrong bearer do not use up the owner's rate limit.

CORS: `Access-Control-Allow-Origin: *` on every answer, with no credentials. `OPTIONS` answers the preflight (methods `GET, PUT, POST, DELETE, OPTIONS`, headers `Authorization, Content-Type`).

Expiry:

- An inbox note is deleted 30 days after it arrived.
- A room is deleted when no call has used it for 180 days.

Each room's Durable Object sets an alarm for the next expiry. Every call also runs expiry first, so an expired item is never served even if an alarm is late. When a room holds nothing, its object deletes all of its storage.

## Files

| File | What |
|---|---|
| `src/relay.ts` | The handler (`handleRequest`, `Room`), the `RoomStore` interface, the in-memory store and `memoryRelay()`. No Cloudflare or Node imports. |
| `src/sqlstore.ts` | `SqlRoomStore`, the room store on a Durable Object's SQLite (tested on `node:sqlite`). |
| `src/worker.ts` | The Worker entry and the `MailboxRoom` Durable Object class (alarms). |
| `dev.ts` | The local dev server: plain Node `http`, same handler, rooms in memory. |
| `wrangler.toml` | The deploy config (`g2hud-mailbox`). |
| `tsconfig.json` | Type-checks `src/` with `@cloudflare/workers-types` (`npm run typecheck` runs it). |

## Run it locally

```sh
npm run mailbox:dev                    # http://127.0.0.1:8790, loopback only, rooms in memory
MAILBOX_PORT=9000 npm run mailbox:dev  # another port
curl http://127.0.0.1:8790/healthz     # ok
```

Point the app or the plugin at `http://127.0.0.1:8790`. In a test, call the relay in process:

```ts
import { memoryRelay } from "../mailbox/src/relay";        // relay.handle(request) => Promise<Response>, optional fake clock
import { startDevServer } from "../mailbox/dev";           // await startDevServer({ port: 0 }) => { origin, close }
```

Tests: `npx vitest run test/mailbox-relay.test.ts`.

## Deploy (the owner does this once)

You need a free Cloudflare account. Run these from the repo root:

1. Run `npx wrangler login`. A browser opens. Sign in to Cloudflare and allow access.
2. If this is the account's first Worker, open the Cloudflare dashboard, go to **Workers & Pages**, and choose a `workers.dev` subdomain. This is the `<account>` part of the URL.
3. Run `npm run mailbox:deploy`. It runs `npx wrangler deploy --config mailbox/wrangler.toml` and creates the `MailboxRoom` Durable Object class (migration `v1`).
4. Make sure it works: `curl https://g2hud-mailbox.<account>.workers.dev/healthz` prints `ok`.
5. Put the origin `https://g2hud-mailbox.<account>.workers.dev` in the Answers store build and the Obsidian plugin, and in the app's Even Hub network whitelist.

To see the relay's log lines live, run `npx wrangler tail --config mailbox/wrangler.toml`. Tail also shows each request's URL, so treat its output as private.

To update, run `npm run mailbox:deploy` again. Rooms are kept. Do not rename the `MailboxRoom` class or remove the `v1` migration, or the stored rooms are lost.

## Cost on the Workers Free plan

The relay costs nothing on the free plan. When a daily limit runs out, calls fail until 00:00 UTC (the relay answers 503); nothing is billed. The limits that matter:

| Limit (Free) | Value | What it means here |
|---|---|---|
| Worker + Durable Object requests | 100,000 / day each | A plugin that polls the inbox once a minute uses about 1,440 a day, so about 60 users fit. |
| SQLite rows written | 100,000 / day | A note is 1 row. An index upload is up to 7 rows plus its deletes. Upload the index only when it changes. |
| SQLite rows read | 5,000,000 / day | Not a concern. |
| Durable Object storage | 5 GB per account | A full room is at most 225 MiB (25 + 200 × 1). A typical room is a few MB. |
| Row / BLOB size | 8 MB | Why the index is stored in 4 MiB chunks. |
| Worker CPU | 10 ms per request | The Worker only routes. The Durable Object does the work and has 30 s. |
| Request body | 100 MB | Over 25 MiB, so an index upload fits. |

Sources: [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/), [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

For more users, move to Workers Paid ($5 a month). The same code runs there, with higher limits.

## Delete a room

- **The user:** send `DELETE /v1/rooms/{room}` with the room's bearer. The room and everything in it are gone at once, and the id can be claimed again. (The client has no call for this yet. A "forget this vault" button would use it.)
- **Nothing to do:** a room no call has used for 180 days deletes itself.
- **The operator, everything:** remove the Worker in the dashboard (**Workers & Pages → g2hud-mailbox → Settings → Delete**), or deploy a migration with `deleted_classes = ["MailboxRoom"]`. Both delete every room. One room cannot be deleted from the dashboard, because the operator knows only room ids and the relay keeps no list of them.
