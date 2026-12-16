# Hookbox

A tiny webhook inspector. You get a unique public URL, point any service at it (Stripe, GitHub, your own code), and Hookbox records every request it receives so you can see exactly what was sent, live.

> **Status: work in progress.** The whole backend loop works: create an endpoint, capture requests byte for byte, browse them through a paginated API, and watch them arrive in real time over a live stream. The React UI, GitHub sign-in, and rate limits are next. See the [roadmap](#roadmap).

## Why this exists

Debugging a webhook integration is awkward: the sender is a third party, your own server may not be deployed yet, and logs rarely show the raw request. Hookbox is a disposable receiver that stores the full request (method, headers, query, and the **exact body bytes**) so you can inspect it afterward or watch it arrive.

## Try it in a few minutes

Prerequisites: Node.js 22+, Docker with Compose, Git, `curl`, and `jq`.

You need **three terminals**, because the server and the live stream each hold their terminal open.

**Terminal 1: database and server**

```bash
docker compose up -d db
docker compose ps                 # wait for 127.0.0.1:5439 and "(healthy)"
cd server
npm install
npm run dev                       # leave running; migrations apply on boot
```

**Terminal 2: create an endpoint and open the live stream**

```bash
TOKEN=$(curl -s -X POST localhost:3000/api/endpoints | jq -r .token)
echo "[$TOKEN]"                   # a ~22 character random string
echo $TOKEN > ~/token.txt         # so other terminals can reuse it
curl -N "localhost:3000/api/endpoints/$TOKEN/stream"
```

It prints `retry: 3000` and then waits. That is correct.

**Terminal 3: send requests, then browse them**

```bash
TOKEN=$(cat ~/token.txt)

# Deliberately odd spacing, to prove the body is stored byte for byte
curl -X POST "localhost:3000/h/$TOKEN/stripe?x=1" \
  -H 'content-type: application/json' \
  -d '{ "hello":   "world" }'
curl -X PUT "localhost:3000/h/$TOKEN" -d 'plain text'

# List captured requests (newest first)
curl -s "localhost:3000/api/endpoints/$TOKEN/requests" | jq

# Fetch one in full (use an id from the list)
curl -s "localhost:3000/api/endpoints/$TOKEN/requests/<id>" | jq
```

Terminal 2 prints an event the instant each request lands. The detail response's `body_text` still contains the three spaces after `"hello":`.

## How it works

```
 Third-party service                         You / the browser
        |                                          |
        |  POST /h/<token>/any/path                |  GET  /api/endpoints/<token>/requests
        v                                          |  GET  /api/endpoints/<token>/stream
 +--------------------------------------------------v-----+
 |                   Fastify server (Node)                |
 |                                                        |
 |  Capture route (public)          Read routes           |
 |   1. look up token (404)          list / detail /      |
 |   2. read raw body (413)          delete requests      |
 |   3. INSERT into Postgres         live stream (SSE)    |
 |   4. publish event on bus ------> subscribers          |
 |   5. reply 200 "OK" immediately                        |
 +---------------------------+----------------------------+
                             |
                             v
                  PostgreSQL: endpoints, captured_requests
```

The capture path is deliberately short. Webhook senders retry or give up on slow responses, so the handler does the minimum: validate, store, publish, acknowledge. Browsing and streaming happen on separate routes.

### What a capture records

| Field | Notes |
|---|---|
| `method` | Any HTTP method is accepted |
| `path` | The part after the token, for example `/stripe` |
| `query` | Query string parsed into a JSON object (repeated keys keep the last value) |
| `headers` | All request headers as `jsonb` |
| `body` | **Raw bytes** (`bytea`), never parsed or re-serialized |
| `content_type`, `source_ip`, `received_at` | Convenience columns for filtering and abuse handling |

### How the live stream stays correct

The stream uses Server-Sent Events (SSE): a plain HTTP response that stays open while the server writes events to it. Three details make it reliable:

1. **Event ids are the database row ids.** When a connection drops, the browser reconnects automatically and sends the last id it saw as `Last-Event-ID`.
2. **Subscribe, then replay, then flush.** On reconnect the server first subscribes to new events (buffering them), then replays missed rows from Postgres, then flushes the buffer, de-duplicating by id. No event can slip through the gap and none is delivered twice.
3. **A heartbeat comment (`: ping`) every 15 seconds** stops proxies and load balancers from closing an idle connection.

A fresh connection (no `Last-Event-ID`) receives only new events. History is loaded through the REST API.

### How pagination works

The list API uses a **cursor**, not page numbers. Each response includes `next_cursor`, the id of the last item returned, and the next request passes it back as `before`. The query is `WHERE id < cursor ORDER BY id DESC LIMIT n`. Because the feed constantly receives new rows, offset pagination (`OFFSET 100`) would show duplicates or skip rows between page loads, and gets slower the deeper you go. The cursor version stays correct and fast, and the index on `(endpoint_id, id DESC)` serves it directly.

## API reference

Interactive OpenAPI docs are served at <http://localhost:3000/docs>.

| Method and path | Result |
|---|---|
| `POST /api/endpoints` | `201` with `{ token, url, expires_at }` |
| `GET /api/endpoints/:token` | `200` with the same shape, or `404` |
| `DELETE /api/endpoints/:token` | `204`, or `404` |
| `ANY /h/:token` and `ANY /h/:token/*` | `200 OK` after storing the request |
| `GET /api/endpoints/:token/requests` | `200` with `{ items, next_cursor }` |
| `GET /api/endpoints/:token/requests/:id` | `200` with the full request, or `404` |
| `DELETE /api/endpoints/:token/requests/:id` | `204`, or `404` |
| `GET /api/endpoints/:token/stream` | SSE stream of new requests |
| `GET /healthz` | `{ "ok": true }` if the database answers |

Everything is anonymous for now: anyone holding an endpoint's token can read and delete its data. Ownership and sign-in arrive in a later step.

### List query parameters

| Parameter | Meaning |
|---|---|
| `limit` | Items per page, 1 to 100 (default 50) |
| `before` | Cursor: only return requests with an id lower than this |
| `method` | Filter by HTTP method (case-insensitive) |
| `q` | Case-insensitive text search over the path, headers, and body |

Each list item has `id`, `method`, `path`, `content_type`, `received_at`, and `size` (bytes). The detail response adds `query`, `headers`, `source_ip`, `body_text` (the body if it is valid UTF-8, otherwise `null`), and `body_base64` (always present and lossless).

Search checks an ASCII-safe rendering of the body, so non-ASCII bytes will not match a search for them. Postgres full-text search is the planned upgrade.

### Stream events

Each event looks like this:

```
id: 7
event: request
data: {"id":7,"method":"POST","path":"/stripe","content_type":"application/json","received_at":"2026-12-15T12:00:00.000Z","size":22}
```

To replay what you missed, reconnect with a lower id: `curl -N -H 'Last-Event-ID: 5' .../stream`. Up to 500 missed events are replayed.

### Capture error responses

| Situation | Status |
|---|---|
| Unknown or expired token | `404` |
| Body larger than 256 KB | `413` |

## Design decisions

| Decision | Why |
|---|---|
| **Raw bytes in a `bytea` column** | Webhook signatures (Stripe, GitHub) are computed over the exact bytes sent. Parsing and re-serializing JSON changes whitespace and breaks verification. It also stores forms, XML, and binary correctly. |
| **A custom raw-body parser on the capture route only** | Fastify's defaults would reject or mangle some content types. The capture plugin swaps in one catch-all parser that keeps the buffer untouched, while the rest of the API keeps normal JSON parsing. |
| **128-bit random tokens** | The URL is the credential. Unguessable tokens stop anyone from walking `/h/1`, `/h/2`, and reading other people's data. |
| **404 for unknown, expired, and not-yours** | The API never confirms that someone else's endpoint exists. |
| **Detail lookup filters on both `id` and `endpoint_id`** | Without the second condition, anyone could read another endpoint's request by guessing row ids (an insecure direct object reference). |
| **Expiry checked on every read** | `findActiveEndpoint` filters on `expires_at > now()`, so expired data is never served even before any cleanup job exists. |
| **Cursor (keyset) pagination** | Correct under constant inserts and constant-time on deep pages. |
| **Fetch `limit + 1` rows** | Tells us whether another page exists without a second `COUNT` query. |
| **SSE instead of WebSockets** | The traffic is one-way. SSE runs over plain HTTP, reconnects automatically, and has built-in catch-up via `Last-Event-ID`. WebSockets would need hand-built reconnection and heartbeats. |
| **In-process event bus** | Simple and correct for one server instance. To scale out, publish with Postgres `pg_notify` and have each instance `LISTEN`, which needs no new infrastructure. |
| **No auth on the capture URL** | Third-party services cannot log in, so the token is the only credential. |
| **Hard 256 KB body cap** | A public, unauthenticated write endpoint needs a cost and abuse limit. Fastify returns `413` automatically. |
| **Plain `pg` with hand-written SQL, no ORM** | The interesting parts (indexes, bytea, keyset pagination) stay visible and explainable. |
| **Hand-rolled migration runner** | About 30 lines, transactional, and tracked in `schema_migrations`. Enough for this project. |

## Limits

| Limit | Value | Status |
|---|---|---|
| Max request body | 256 KB | Enforced |
| List page size | 100 max | Enforced |
| Anonymous endpoint lifetime | 24 hours (checked on read) | Enforced; physical cleanup comes later |
| Signed-in lifetime | 7 days | Planned (needs auth) |
| Stored requests per endpoint | 200 anonymous, 1,000 signed in | Planned |
| Capture rate | 60 per minute anonymous, 300 signed in | Planned |
| Endpoints per IP or account | 3 anonymous, 20 signed in | Planned |

## Data model

Defined in [`server/migrations/001_init.sql`](server/migrations/001_init.sql).

- **`endpoints`**: `token` (unique, random), optional `owner_id`, `expires_at`
- **`captured_requests`**: one row per received request, linked to its endpoint with `ON DELETE CASCADE`
- **`users`** and **`sessions`**: created now for the auth step; only a SHA-256 of each session id will be stored
- **Index** `captured_feed_idx (endpoint_id, id DESC)` serves the main query, newest requests for one endpoint

Migrations are plain `.sql` files applied in filename order, each in its own transaction, tracked in `schema_migrations`. Run them manually with `npm run migrate`.

## Configuration

Settings live in [`server/src/config.ts`](server/src/config.ts), including every number from the spec.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | `postgres://hookbox:hookbox@localhost:5439/hookbox` | Postgres connection string |
| `PUBLIC_URL` | `http://localhost:3000` | Base URL used to build capture links |
| `NODE_ENV` | unset | `production` enables secure cookies |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | empty | OAuth credentials, used from the auth step onward |

The default database credentials are for local development only.

## Security notes

- Everything captured is attacker-controlled input. It is stored as bytes, and when it is displayed it must be rendered as plain text, never HTML.
- Anonymous endpoints are readable by anyone who has the URL. Treat the URL like a password and do not send real secrets to it.
- The dev database is bound to `127.0.0.1`, so it is not reachable from your network.
- The server runs with `trustProxy: true`, so it believes the `X-Forwarded-For` header when recording client IPs. That is correct behind a trusted reverse proxy and spoofable if the app is exposed directly. Only deploy it behind a proxy you trust.
- Never commit `.env` files, OAuth secrets, or production database URLs.

## Project structure

```
hookbox/
  docker-compose.yml            Postgres for local development
  .github/workflows/ci.yml      Typecheck, migrate, and test on every push
  server/
    migrations/001_init.sql     Schema
    src/
      index.ts                  Entry point: migrate, then listen
      app.ts                    Fastify app, OpenAPI docs, route registration, /healthz
      config.ts                 Limits and environment settings
      db.ts                     Postgres pool
      migrate.ts                Migration runner
      endpoints.ts              Token generation and endpoint lookups
      bus.ts                    In-process event bus feeding the live stream
      routes/
        endpoints.ts            Create, get, and delete endpoints
        capture.ts              The public capture route
        requests.ts             List, detail, and delete captured requests
        stream.ts               Live Server-Sent Events feed
```

## Scripts (run in `server/`)

| Script | What it does |
|---|---|
| `npm run dev` | Start the server with auto-reload |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | Type-check without emitting files |
| `npm run migrate` | Apply pending migrations |
| `npm test` | Run tests (none yet) |

## Continuous integration

GitHub Actions runs on every push and pull request. It starts a throwaway Postgres container, installs dependencies, type-checks, applies migrations, and runs the tests. The CI database password is stored as the repository secret `CI_DB_PASSWORD`.

## Troubleshooting

**`password authentication failed for user "hookbox"`**
The app is reaching a different Postgres than the Docker one. Usually a Postgres installed on Windows owns port 5432, which is why this project maps Docker to **5439**. Check for stale environment overrides with `echo $DATABASE_URL`, or reset the Docker volume (this deletes local data): `docker compose down -v && docker compose up -d db`.

**`ECONNREFUSED` on port 5439**
The database container isn't running, or is running with old port settings. Run `docker compose ps`. You need `127.0.0.1:5439->5432/tcp` and `(healthy)`. If not, check that `docker-compose.yml` says `ports: ["127.0.0.1:5439:5432"]`, then `docker compose up -d db`.

**`curl` says "Failed to connect" on port 3000**
The dev server isn't running. It holds its terminal, so use a second terminal for curl and psql.

**`{"error":"not_found"}` when sending a request**
`$TOKEN` is empty or stale in that terminal. Shell variables do not carry over between terminals. Check with `echo "[$TOKEN]"`, then create a new endpoint or reload it with `TOKEN=$(cat ~/token.txt)`. A token also stops working if you wiped the database with `docker compose down -v`.

**The live stream shows only `: ping` lines**
The stream only pushes requests that arrive while it is connected. Send a new request while it is open, or reconnect with `-H 'Last-Event-ID: <lower id>'` to replay earlier ones. `Last-Event-ID: 0` replays nothing.

**`'tsx' is not recognized`**
Run `npm install` inside `server/`.

## Roadmap

- [x] Spec and non-goals
- [x] Stack, repo scaffold, and config
- [x] Docker Compose and CI
- [x] Data model, migrations, and health check
- [x] Capture endpoint (the hot path)
- [x] Read API with cursor pagination and OpenAPI
- [x] Live updates with Server-Sent Events
- [ ] React frontend
- [ ] GitHub authentication and ownership
- [ ] Rate limits and caps
- [ ] Background expiry cleanup
- [ ] Replay with SSRF protection
- [ ] Test suite and load test
- [ ] Observability and graceful shutdown
- [ ] Deployment and design docs