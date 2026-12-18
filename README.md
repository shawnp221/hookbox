# Hookbox

A tiny webhook inspector. You get a unique public URL, point any service at it (Stripe, GitHub, your own code), and Hookbox records every request it receives so you can see exactly what was sent, live, in your browser. You can search it, replay it, and forward it to your own machine.

> **Status: v1 complete.** Capture, live feed, React UI, GitHub sign-in, rate limits, automatic expiry, SSRF-protected replay, a test suite, a load test, structured logging and metrics, graceful shutdown, and a one-container Docker deployment. See the [user guide](docs/USER_GUIDE.md) for how to use it and the [roadmap](#roadmap) for ideas beyond v1.

**Live demo:** `https://<your-host>` (replace this after you deploy)

![Hookbox demo](docs/demo.gif)

## Why this exists

Debugging a webhook integration is awkward: the sender is a third party, your own server may not be deployed yet, and logs rarely show the raw request. Hookbox is a disposable receiver that stores the full request (method, headers, query, and the **exact body bytes**) so you can inspect it afterward, watch it arrive, or send it again.

## Features

- Unguessable capture URLs (`/h/<token>`) that accept any HTTP method and sub-path
- Raw request bytes stored exactly as received, so webhook signatures can be verified later
- Live feed over Server-Sent Events, with automatic catch-up after a dropped connection
- Search, method filter, and cursor-paginated history, with JSON pretty-printing in the UI
- Anonymous use with no signup (24-hour endpoints), or GitHub sign-in for 7-day endpoints
- Replay a captured request to any public URL, with SSRF protection
- A small CLI that forwards captured requests to a server on your own machine
- Rate limits, storage caps, and automatic cleanup of expired data
- Structured logs that never contain endpoint tokens, a `/metrics` endpoint, and graceful shutdown
- Ships as a single Docker container that serves both the API and the web app

## Performance

Measured with [k6](https://k6.io) against the compiled server on a development laptop (Windows, Postgres in Docker on the same machine). Two tests answer two different questions.

**1. Does it meet the spec target?** A steady 100 captures per second for 30 seconds:

| Metric | Result | Spec target |
|---|---|---|
| Sustained throughput | **100 captures per second** (3,001 requests in 30 s) | 100 per second |
| p95 latency | **10.07 ms** | under 100 ms |
| Average / median latency | 6.83 ms / 6.51 ms | |
| Slowest request | 44.1 ms | |
| Errors | 0 failed, 100% returned `200` | |
| Virtual users needed | 1 to 2 (of 20 allowed) | |

p95 is about a tenth of the allowed budget, so the target is met with a wide margin.

**2. How much headroom is there?** 50 virtual users sending as fast as possible for 30 seconds:

| Metric | Result |
|---|---|
| Peak throughput | **about 850 captures per second** (25,539 requests) |
| p95 latency | 86 ms |
| Average / median latency | 59 ms / 63 ms |
| Errors | 0 failed, 100% returned `200` |

This run saturates the server, so its latency mostly reflects requests queueing at roughly 8x the target load. It shows headroom, not typical latency.

Caveats: both runs use one anonymous endpoint, a small JSON body, a single server instance, and a load generator sharing the machine, so treat the numbers as a local baseline rather than a production guarantee. Rate limits were raised for the runs (see [Load test](#load-test)).

## Try it

Prerequisites: Node.js 22+, Docker with Compose, Git, `curl`, and `jq`.

### Quickest: run everything in Docker

```bash
docker compose up --build
```

Open <http://localhost:3000>. One container serves the API and the web app, and Postgres runs beside it. Stop it with Ctrl+C, or `docker compose down` if it is running in the background. GitHub sign-in is optional; to enable it, add `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `PUBLIC_URL=http://localhost:3000` to the `app` service and register `http://localhost:3000/auth/github/callback` as the callback URL.

For day-to-day development with auto-reload, use the steps below instead. New to the tool? Read the [user guide](docs/USER_GUIDE.md).

### 1. Start the database and API

```bash
# from the repo root
docker compose up -d db
docker compose ps                 # wait for 127.0.0.1:5439 and "(healthy)"

cd server
npm install
npm run dev                       # leave running; migrations apply on boot
```

### 2. Start the web app (second terminal)

```bash
cd web
npm install
npm run dev                       # prints http://localhost:5173
```

Open <http://localhost:5173>, click **Create endpoint**, and you land on a page showing your capture URL.

### 3. Send requests (third terminal)

Copy the URL shown on the page. Only the part after `/h/` is the token.

```bash
URL="http://localhost:5173/h/<your-token>"

# Deliberately odd spacing, to prove the body is stored byte for byte
curl -X POST "$URL/stripe?x=1" -H 'content-type: application/json' -d '{ "hello":   "world" }'
curl -X PUT  "$URL" -d 'plain text'
curl "$URL/ping"
```

Each request appears in the list within a second, with no refresh. Click a row for headers, query, and body, and try the method filter and the search box.

To confirm payloads are treated as text and never as HTML:

```bash
curl -X POST "$URL/xss" -d '<img src=x onerror=alert(1)>'
```

It should display as literal text, and no alert should fire.

### Optional: GitHub sign-in

Sign-in is optional locally. Without it everything above still works anonymously. Replay requires sign-in.

1. On GitHub, go to **Settings, Developer settings, OAuth Apps, New OAuth App**.
2. Homepage URL: `http://localhost:5173`. Authorization callback URL: `http://localhost:5173/auth/github/callback`.
3. Copy the Client ID, generate a client secret (GitHub shows it once), and start the server with:

```bash
export PUBLIC_URL=http://localhost:5173
export GITHUB_CLIENT_ID=<your client id>
export GITHUB_CLIENT_SECRET=<your client secret>
npm run dev
```

Always start the login from port 5173, not 3000. Never put the client secret in a committed file.

### Forward captures to your own machine

The server cannot reach your laptop, so a small client-side script streams captures from Hookbox and forwards them to a local server. It works for **anonymous** endpoints only.

```bash
cd server
npx tsx cli/listen.ts <token> http://localhost:4000 http://localhost:3000
```

The arguments are the endpoint token, the local URL to forward to, and the Hookbox address (optional, default `http://localhost:3000`). It prints `Listening on ...`, forwards each captured request with its method, path, and raw body, reports failures if your local server is down, and reconnects if the stream drops.

## How it works

```
 Third-party service                      Browser (React app)
        |                                       |
        | POST /h/<token>/...                   | GET /api/endpoints/<token>/requests
        |                                       | GET /api/endpoints/<token>/stream  (live)
        |                                       | POST .../requests/<id>/replay
        v                                       v
 +------------------------------------------------------------+
 |                   Fastify server (Node)                    |
 |                                                            |
 |  Capture route (public)         API routes (owner checks)  |
 |   1. body > 256 KB?  -> 413     list / detail / delete     |
 |   2. IP flooding?    -> 429     live stream (SSE)          |
 |   3. token valid?    -> 404     replay (signed-in, SSRF-   |
 |   4. endpoint rate?  -> 429       protected outbound call) |
 |   5. INSERT into Postgres       create / manage endpoints  |
 |   6. publish event on bus       GitHub OAuth, sessions     |
 |   7. trim old rows (async)                                 |
 |   8. reply 200 "OK"                                        |
 +----------------------------+-------------------------------+
                              |
              PostgreSQL: users, sessions,
              endpoints, captured_requests
                              ^
              cleanup job: deletes expired endpoints
```

The capture path is deliberately short. Webhook senders retry or give up on slow responses, so the handler does the minimum and acknowledges. Browsing, streaming, replay, and housekeeping all happen elsewhere.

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

The stream uses Server-Sent Events (SSE): a plain HTTP response that stays open while the server writes events to it.

1. **Event ids are the database row ids.** After a dropped connection, the browser reconnects automatically and sends the last id it saw as `Last-Event-ID`.
2. **Subscribe, then replay, then flush.** On reconnect the server subscribes to new events (buffering them), replays missed rows from Postgres, then flushes the buffer, de-duplicating by id. Nothing slips through the gap and nothing is delivered twice.
3. **A heartbeat comment (`: ping`) every 15 seconds** stops proxies from closing an idle connection.

The web app loads history over REST and merges live events into the same list by id, so reloads and reconnects never show gaps or duplicates. While a text search is active, live events pause, because search runs on the server.

### How pagination works

The list API uses a **cursor**, not page numbers. Each response includes `next_cursor`, the id of the last item returned, and the next request passes it back as `before`. The query is `WHERE id < cursor ORDER BY id DESC LIMIT n`. Offset pagination would show duplicates or skip rows on a feed that constantly receives new data, and it gets slower the deeper you go. The cursor stays correct and fast, served by the index on `(endpoint_id, id DESC)`.

### How access works

| Endpoint type | Who can read it | Who can send to it | Who can replay from it |
|---|---|---|---|
| **Anonymous** (created signed out) | Anyone who has the URL | Anyone | Any signed-in user |
| **Owned** (created signed in) | Only the owner | Anyone | The owner |

Sending to a capture URL never requires login, because third-party services cannot log in. Anyone who isn't allowed to read an endpoint gets `404`, never `403`, so the API doesn't reveal which tokens exist. All of this goes through a single `authorize()` function that every route uses.

### How replay works, and why it is dangerous

Replay makes **the server** send an HTTP request to a URL chosen by a user. That is a classic server-side request forgery (SSRF) risk: an attacker could aim it at `http://169.254.169.254/` (the cloud metadata service that hands out credentials), at `localhost`, or at an internal admin panel, and the server would reach them from inside your network. Each defense below closes a specific bypass.

| Defense | What it stops |
|---|---|
| Only `http:` and `https:` are allowed | `file:`, `ftp:`, `javascript:`, and similar schemes |
| URLs are parsed with the WHATWG `URL` class before any check | Encoded tricks: `http://2130706433/` and `http://0x7f.1/` both normalize to `127.0.0.1` and are blocked |
| IP literals in the URL are checked directly | Literals skip DNS, so the DNS check alone would never see them |
| `localhost`, `*.localhost`, and `*.internal` hostnames are rejected | Obvious internal names |
| **Our own DNS lookup runs at connect time and the connection uses the address it vetted** | **DNS rebinding**, where a hostname returns a public IP for validation and a private one for the real connection |
| A host is rejected if **any** address it resolves to is private | Hosts that return a mix of public and private records |
| Redirects are never followed | A public URL answering `302 Location: http://169.254.169.254/` |
| 5 s connect timeout, 10 s header and body timeouts, 1 MB response cap | Slow or huge responses tying up the server |
| Replay requires sign-in and is limited to 10 per minute per user | Anonymous abuse and scanning |
| Errors return only fixed codes (`invalid_url`, `scheme_not_allowed`, `blocked_address`, `request_failed`) | Using the endpoint as an oracle to probe networks |

Blocked ranges include `0.0.0.0/8`, `10/8`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, `100.64/10`, multicast and reserved space, IPv6 loopback, unique-local, link-local, and IPv4-mapped IPv6 addresses.

Replay sends the stored method, headers (minus `host`, `content-length`, `connection`, `transfer-encoding`, `x-forwarded-for`, and `x-forwarded-proto`), and the exact stored body bytes. It returns the target's status, whether the response was truncated, and the first 4,096 characters of the body. Replaying to `localhost` is deliberately unsupported on the server, because it would hit the server itself. The CLI forwarder covers that case from your own machine.

### Limits and abuse protection

The capture URL is public and writes to the database, so several layers protect it.

| Layer | What it does |
|---|---|
| Body cap | Bodies over 256 KB are rejected with `413` before they reach the handler |
| Per-IP flood guard | 600 captures per minute per IP across all endpoints, checked before any database work |
| Per-endpoint rate limit | 60 per minute (anonymous) or 300 per minute (owned), `429` with `Retry-After` |
| Rolling storage cap | Only the newest 200 (anonymous) or 1,000 (owned) requests are kept per endpoint |
| Endpoint caps | 3 active anonymous endpoints per IP, 20 per signed-in account, plus 10 creations per minute per IP |
| Replay limit | 10 per minute per signed-in user |
| Expiry | Expired endpoints stop working immediately and are physically deleted by a background job |

## API reference

Interactive OpenAPI docs are served at <http://localhost:3000/docs>.

| Method and path | Result |
|---|---|
| `POST /api/endpoints` | `201` with `{ token, url, expires_at }`. Owned if you are signed in |
| `GET /api/endpoints/:token` | Endpoint info, or `404` |
| `DELETE /api/endpoints/:token` | `204`, or `404` |
| `GET /api/my/endpoints` | Your active endpoints (`401` if signed out) |
| `ANY /h/:token` and `ANY /h/:token/*` | `200 OK` after storing the request |
| `GET /api/endpoints/:token/requests` | `{ items, next_cursor }` |
| `GET /api/endpoints/:token/requests/:id` | The full request, or `404` |
| `DELETE /api/endpoints/:token/requests/:id` | `204`, or `404` |
| `POST /api/endpoints/:token/requests/:id/replay` | Body `{ "url": "https://..." }`. Returns `{ status, truncated, body_preview }`. Signed-in only |
| `GET /api/endpoints/:token/stream` | SSE stream of new requests |
| `GET /auth/github` | Starts GitHub login |
| `GET /auth/github/callback` | Finishes login and sets the session cookie |
| `POST /auth/logout` | Ends the session |
| `GET /api/me` | `{ "user": { id, login } }`, or `{ "user": null }` |
| `GET /healthz` | `{ "ok": true }` if the database answers |

### List query parameters

| Parameter | Meaning |
|---|---|
| `limit` | Items per page, 1 to 100 (default 50) |
| `before` | Cursor: only return requests with an id lower than this |
| `method` | Filter by HTTP method (case-insensitive) |
| `q` | Case-insensitive text search over the path, headers, and body |

Each list item has `id`, `method`, `path`, `content_type`, `received_at`, and `size` in bytes. The detail response adds `query`, `headers`, `source_ip`, `body_text` (the body if it is valid UTF-8, otherwise `null`), and `body_base64` (always present and lossless). Search checks an ASCII-safe rendering of the body, so non-ASCII bytes will not match; Postgres full-text search is the planned upgrade.

### Stream events

```
id: 7
event: request
data: {"id":7,"method":"POST","path":"/stripe","content_type":"application/json","received_at":"2026-12-15T12:00:00.000Z","size":22}
```

To replay what you missed, reconnect with a lower id: `curl -N -H 'Last-Event-ID: 5' .../stream`. Up to 500 missed events are replayed. A fresh connection receives only new events.

### Error responses

| Situation | Status |
|---|---|
| Unknown, expired, or not-yours endpoint | `404` with `{"error":"not_found"}` |
| Body larger than 256 KB | `413` |
| Rate limited | `429` with `{"error":"rate_limited"}` and a `Retry-After` header |
| Endpoint cap reached | `429` with `{"error":"endpoint_limit","limit":N}` |
| Not signed in (`/api/my/endpoints`) | `401` |
| Replay without sign-in (on a readable endpoint) | `401` with `{"error":"sign_in_required"}` |
| Replay refused or failed | `400` with `invalid_url`, `scheme_not_allowed`, `blocked_address`, or `request_failed` |
| Invalid path or query parameters | `400` with a validation message |

## Limits summary

| Limit | Anonymous | Signed in |
|---|---|---|
| Max request body | 256 KB | 256 KB |
| Endpoint lifetime | 24 hours | 7 days |
| Stored requests per endpoint | 200 (oldest roll off) | 1,000 |
| Capture rate | 60 per minute per endpoint | 300 per minute per endpoint |
| Active endpoints | 3 per IP | 20 per account |
| Replay | not available | 10 per minute, 10 s timeout, 1 MB response cap |
| List page size | 100 max | 100 max |

## Testing

```bash
cd server
npm test
```

The suite uses [Vitest](https://vitest.dev) and runs against a real Postgres (the Docker one locally, a service container in CI), because mocks would never catch a wrong index, a bad cascade, or a migration mistake. Migrations are applied automatically before the tests start, and Fastify's in-process `inject()` runs full requests without opening a port.

| Test file | What it proves |
|---|---|
| `src/replay.test.ts` | Unit tests for the SSRF validator: private IPv4 and IPv6 ranges (including IPv4-mapped forms), bad schemes, decimal and hex IP tricks, garbage input, and that a public URL is accepted |
| `src/app.test.ts` | Integration tests: the exact request bytes are stored; unknown and expired tokens return `404`; oversized bodies return `413`; rate limits return `429` with `Retry-After`; only the newest `maxRequests` rows are kept; pagination has no duplicates when new data arrives mid-browse; one endpoint's URL cannot read another's requests; owned endpoints are hidden from strangers but still accept captures; the cleanup job deletes expired endpoints and their requests |
| `web/e2e/live.spec.ts` | One Playwright end-to-end test: create an endpoint in the browser, send a request, and see it appear live |

Run the end-to-end test with both dev servers running:

```bash
cd web
npx playwright install chromium     # first time only
npx playwright test
```

### Load test

The k6 script `loadtest.js` at the repo root posts a small JSON body at a **constant 100 requests per second** for 30 seconds and fails if p95 latency exceeds 100 ms, which is the spec target. Rate limits would reject nearly everything, so run the compiled server with them raised (the limits are environment-overridable for exactly this reason):

```bash
# terminal 1: server with raised limits
cd server
export ANON_CAPTURE_PER_MIN=1000000 IP_FLOOD_PER_MIN=1000000
npm run build && npm start

# terminal 2: from the repo root
TOKEN=$(curl -s -X POST localhost:3000/api/endpoints | jq -r .token)
k6 run -e URL=http://localhost:3000/h/$TOKEN loadtest.js

# afterward, delete the test endpoint (removes its rows too)
docker compose exec db psql -U hookbox -c "delete from endpoints where token = '$TOKEN'"
```

To measure headroom instead of the spec target, swap the `options` in `loadtest.js` for a flat-out run:

```js
export const options = {
  vus: 50,
  duration: '30s',
  thresholds: { http_req_duration: ['p(95)<100'] },
};
```

## Observability and operations

| Feature | What it does |
|---|---|
| **Structured JSON logs** | Fastify's built-in pino logger. Every line carries a request id, which is also returned in the `x-request-id` response header, so a user can quote it in a bug report |
| **Tokens never reach the logs** | Endpoint tokens are credentials that appear in URLs. The request logger replaces them, so `/h/<token>` is logged as `/h/:token` and the token after `/endpoints/` becomes `:token`. Headers, cookies, and captured bodies are never logged |
| **`GET /healthz`** | Returns `{ "ok": true }` only if the database answers. Point your host's health check at it |
| **`GET /metrics`** | Plain-text counters: `hookbox_captures_total`, `hookbox_rate_limited_total`, and `hookbox_sse_connections`. They live in memory and reset on restart |
| **Graceful shutdown** | On SIGTERM or SIGINT the server stops the cleanup timer, closes the open live streams (otherwise they would block shutdown forever), lets in-flight requests finish, and closes the database pool. Browsers reconnect and catch up with `Last-Event-ID`, so a deploy loses no captures |
| **Cleanup job** | Runs at startup and every 5 minutes, deleting expired endpoints, their requests, and expired sessions in small batches |

`/metrics` is unauthenticated and exposes only counts. Do not advertise it, and restrict it at your proxy if your host allows.

## Deployment

Hookbox ships as one container. The production image is a multi-stage build: one stage builds the React app, one compiles the server, and the final stage contains only compiled output and production dependencies. It runs as the unprivileged `node` user, and the server serves the built web app itself, so there is no CORS to configure. Any host that runs a Dockerfile and offers managed Postgres works (Render, Railway, Fly.io, and others).

1. **Provision a managed Postgres** and copy its connection string. If it requires TLS, add `?sslmode=require`.
2. **Create a web service from this repo's `Dockerfile`**, running a single instance.
3. **Set environment variables** through the host's secrets settings, never in a committed file:

| Variable | Value |
|---|---|
| `DATABASE_URL` | The managed Postgres connection string |
| `PUBLIC_URL` | Your public `https://` address |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | From a **separate production** GitHub OAuth app (callback `https://<your-host>/auth/github/callback`) |

`NODE_ENV=production` and `HOST=0.0.0.0` are already set in the image, and the host normally injects `PORT`. **Do not** set `ANON_CAPTURE_PER_MIN`, `USER_CAPTURE_PER_MIN`, or `IP_FLOOD_PER_MIN` in production. Those exist for load tests, and setting them would disable your rate limits.

4. **Set the health check path** to `/healthz`.
5. **Check the idle timeout.** The platform's connection timeout must be longer than the live stream's 15-second heartbeat.
6. **Smoke test:**

```bash
BASE=https://<your-host>
curl $BASE/healthz
TOKEN=$(curl -s -X POST $BASE/api/endpoints | jq -r .token)
curl -X POST "$BASE/h/$TOKEN" -d hello      # OK
```

Then open the site, create an endpoint, watch a request arrive live, and sign in.

**Scaling beyond one instance.** v1 is built for a single instance. To run several: apply migrations as a one-off release step instead of at boot, guard the cleanup job with a Postgres advisory lock (`pg_try_advisory_xact_lock`), publish capture events with `pg_notify` and `LISTEN` on each instance instead of the in-process bus, and move rate-limit counters to Redis. The server must also sit behind a proxy you trust, because it believes `X-Forwarded-For`.

## Documentation

| Document | Contents |
|---|---|
| [User guide](docs/USER_GUIDE.md) | How to use Hookbox: creating endpoints, connecting services, searching, replaying, forwarding, limits, and troubleshooting |
| [Product spec](docs/spec.md) | Users, core loop, limits, and explicit non-goals |
| [Threat model](docs/threat-model.md) | The replay and SSRF analysis |
| [Decision records](docs/adr) | Why SSE over WebSockets, why keyset pagination, and how replay is defended |

## Design decisions

| Decision | Why |
|---|---|
| **Raw bytes in a `bytea` column** | Webhook signatures (Stripe, GitHub) are computed over the exact bytes sent. Parsing and re-serializing JSON changes whitespace and breaks verification. |
| **A raw-body parser on the capture route only** | Fastify's defaults would reject or mangle some content types. The capture plugin keeps the buffer untouched, while the rest of the API keeps normal JSON parsing. |
| **128-bit random tokens** | The URL is the credential. Unguessable tokens stop anyone from walking `/h/1`, `/h/2`. |
| **404 instead of 403** | The API never confirms that someone else's endpoint exists. |
| **Detail queries filter on both `id` and `endpoint_id`** | Without the second condition, anyone could read another endpoint's request by guessing row ids (an insecure direct object reference). |
| **One `authorize()` function for every route** | Access control scattered across handlers is how authorization bugs happen. One function is easy to test and audit. |
| **Cursor (keyset) pagination** | Correct under constant inserts and constant-time on deep pages. |
| **SSE instead of WebSockets** | The traffic is one-way. SSE uses plain HTTP, reconnects automatically, and has built-in catch-up. |
| **In-process event bus** | Correct for one server instance. To scale out, publish with Postgres `pg_notify` and have each instance `LISTEN`, which needs no new infrastructure. |
| **GitHub OAuth, no passwords** | Removes password hashing, resets, and breach liability. The audience already has GitHub accounts. |
| **Server-side sessions in an `httpOnly` cookie** | JavaScript cannot read the cookie, so an XSS bug cannot steal it. Only a SHA-256 hash of the session id is stored, so a leaked database cannot be replayed as logins. |
| **OAuth `state` parameter** | Ties the login callback to the browser that started it, blocking login CSRF. |
| **`SameSite=Lax` cookies** | Browsers will not send the session cookie on cross-site POST or DELETE requests, which covers CSRF for this API. |
| **Anonymous-first** | The main use case is "I need a URL right now," so signing in is optional. Longer retention is the reason to sign in. |
| **Payloads rendered as text in the UI** | The sender controls the content, so it is never inserted as HTML. The app never uses `dangerouslySetInnerHTML`. |
| **Vite dev proxy** | The browser sees one origin, so there is no CORS setup and the SSE connection sends cookies automatically. |
| **Hand-rolled in-memory rate limiter** | Zero dependencies and easy to explain. Trade-offs: counters reset on restart, are per-instance, and allow up to a 2x burst across a window boundary. A sliding window fixes the burst, and Redis fixes per-instance state. |
| **Trimming old rows is fire-and-forget** | The sender should never wait on housekeeping. |
| **Expiry checked on every read, plus a cleanup job** | The read-time check guarantees correctness even if the job is late. The job only reclaims space, in small batches so deletes never hold long locks. |
| **Replay vets the address at connect time with `undici`'s custom `lookup`** | Validating a hostname and then connecting separately leaves a gap for DNS rebinding. Using the exact address that was checked closes it. |
| **`undici.request()` instead of `fetch` for replay** | It does not follow redirects by default, and it accepts a custom connection agent. |
| **Replay to `localhost` happens on the client** | Server-side it would hit the server itself. The CLI forwarder runs on your machine, so it can reach local services safely. |
| **Real Postgres in integration tests, one end-to-end test** | Mocks hide index, cascade, and migration bugs. One E2E test proves the whole loop without the flakiness of many. |
| **Plain `pg` with hand-written SQL, no ORM** | Indexes, bytea, and keyset pagination stay visible and explainable. |

## Data model

Defined in [`server/migrations/001_init.sql`](server/migrations/001_init.sql).

- **`endpoints`**: unique random `token`, optional `owner_id`, `creator_ip`, `expires_at`
- **`captured_requests`**: one row per received request, linked to its endpoint with `ON DELETE CASCADE`, so deleting an endpoint cleans up its requests
- **`users`**: GitHub id and login
- **`sessions`**: the SHA-256 of the session cookie, the user, and an expiry
- **Index** `captured_feed_idx (endpoint_id, id DESC)` serves the main query: newest requests for one endpoint

Migrations are plain `.sql` files applied in filename order, each in its own transaction, tracked in `schema_migrations`. They run automatically on server start, or manually with `npm run migrate`.

## Configuration

Settings live in [`server/src/config.ts`](server/src/config.ts), including every number from the spec.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Address to bind. The Docker image sets `0.0.0.0` so the container is reachable |
| `LOG_LEVEL` | `info` | Log verbosity |
| `DATABASE_URL` | `postgres://hookbox:hookbox@localhost:5439/hookbox` | Postgres connection string |
| `PUBLIC_URL` | `http://localhost:3000` | Base URL for capture links and the OAuth redirect. Use `http://localhost:5173` in development when signing in |
| `NODE_ENV` | unset | `production` enables secure cookies and serves the built web app (set in the Docker image) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | empty | GitHub OAuth app credentials (required only for sign-in and replay) |
| `ANON_CAPTURE_PER_MIN` | `60` | Capture rate for anonymous endpoints |
| `USER_CAPTURE_PER_MIN` | `300` | Capture rate for owned endpoints |
| `IP_FLOOD_PER_MIN` | `600` | Per-IP capture flood guard |

The rate variables exist so tests and load tests can raise them. The default database credentials are for local development only.

## Security notes

- Everything captured is attacker-controlled input. It is stored as bytes and displayed as plain text, never HTML.
- Anonymous endpoints are readable by anyone who has the URL. Treat the URL like a password and do not send real secrets to it. Captured payloads can contain secrets, so delete endpoints you no longer need.
- Replay is the highest-risk feature. See [How replay works](#how-replay-works-and-why-it-is-dangerous) for the full list of SSRF defenses and what each one stops.
- Session cookies are `httpOnly` and `SameSite=Lax`, and `Secure` in production. Only a hash of each session id is stored.
- Replay and CLI testing use a live session cookie. Pass it with a header or environment variable instead of saving it in a file, and log out when you are done.
- The dev database and the API are bound to `127.0.0.1` by default, so neither is reachable from your network. The Docker image sets `HOST=0.0.0.0` so the container works, and `docker-compose.yml` publishes its ports on localhost only.
- Logs never contain endpoint tokens, headers, cookies, or captured bodies.
- `/metrics` is unauthenticated and exposes only counters. Do not advertise it.
- The production container runs as the unprivileged `node` user.
- The server runs with `trustProxy: true`, so it believes the `X-Forwarded-For` header. That is correct behind a trusted reverse proxy and spoofable if the app is exposed directly, which would let a client dodge IP-based limits. Only deploy it behind a proxy you trust.
- Rate-limit counters live in server memory. They reset on restart and are not shared between instances.
- Never commit `.env` files, the GitHub client secret, `cookies.txt`, or production database URLs. If a real secret is ever committed, revoke it first, because deleting the file does not remove it from git history.

## Project structure

```
hookbox/
  Dockerfile                      Multi-stage build: web app, server, slim runtime image
  .dockerignore                   Keeps node_modules and secrets out of the image
  docker-compose.yml              Postgres, plus the app container
  loadtest.js                     k6 load test
  .github/workflows/ci.yml        Typecheck, migrate, and test on every push
  server/
    migrations/001_init.sql       Schema
    vitest.config.ts              Test configuration
    cli/
      listen.ts                   Forward captured requests to a local server
      tsconfig.json               Type-checking settings for the CLI
    src/
      index.ts                    Entry point: migrate, listen, schedule cleanup
      app.ts                      Fastify app, OpenAPI docs, route registration, /healthz
      config.ts                   Limits and environment settings
      db.ts                       Postgres pool
      migrate.ts                  Migration runner
      endpoints.ts                Tokens, endpoint lookups, authorize(), endpoint counts
      auth.ts                     Sessions and getUser()
      bus.ts                      In-process event bus feeding the live stream
      ratelimit.ts                In-memory fixed-window rate limiter
      metrics.ts                  In-memory counters served at /metrics
      jobs.ts                     Expired-data cleanup
      replay.ts                   SSRF-safe outbound replay
      replay.test.ts              SSRF validator unit tests
      app.test.ts                 Integration tests
      test/global-setup.ts        Applies migrations before the tests
      routes/
        endpoints.ts              Create, get, delete, and list your endpoints
        capture.ts                The public capture route
        requests.ts               List, detail, delete, and replay captured requests
        stream.ts                 Live Server-Sent Events feed
        auth.ts                   GitHub OAuth, /api/me, logout
  web/
    vite.config.ts                Dev proxy to the API
    playwright.config.ts          End-to-end test configuration
    e2e/live.spec.ts              End-to-end test
    src/
      api.ts                      Typed fetch helpers
      hooks.ts                    useLiveRequests: history plus live events, merged by id
      App.tsx                     Landing page, endpoint page, detail pane
      App.css                     Responsive, dark-mode-aware styles
  docs/
    USER_GUIDE.md                 How to use Hookbox
    spec.md                       Product spec
    threat-model.md               Replay and SSRF analysis
    adr/                          Architecture decision records
```

## Scripts

Run in `server/`:

| Script | What it does |
|---|---|
| `npm run dev` | Start the API with auto-reload |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | Type-check without emitting files |
| `npm run migrate` | Apply pending migrations |
| `npm test` | Run the unit and integration tests |

Run in `web/`:

| Script | What it does |
|---|---|
| `npm run dev` | Start the Vite dev server on port 5173 |
| `npm run build` | Type-check and build the production bundle |
| `npx playwright test` | Run the end-to-end test (both dev servers must be running) |

Run from the repo root:

| Command | What it does |
|---|---|
| `docker compose up --build` | Build and run Postgres and the app on <http://localhost:3000> |
| `docker compose up -d db` | Start only the database for local development |
| `docker compose stop app` | Send SIGTERM and watch the graceful shutdown |
| `docker compose logs app` | Show the app's structured logs |
| `docker compose down -v` | Stop everything and delete the database volume |

## Continuous integration

GitHub Actions runs three jobs on every push and pull request: the **server** job starts a throwaway Postgres container, installs dependencies, type-checks, applies migrations, and runs the test suite; the **web** job builds the React app; and the **docker** job builds the production image. The CI database password is stored as the repository secret `CI_DB_PASSWORD`.

## Troubleshooting

**`password authentication failed for user "hookbox"`**
The app is reaching a different Postgres than the Docker one. Usually a Postgres installed on Windows owns port 5432, which is why this project maps Docker to **5439**. Check for stale overrides with `echo $DATABASE_URL`, or reset the Docker volume (this deletes local data): `docker compose down -v && docker compose up -d db`.

**`ECONNREFUSED` on port 5439**
The database container isn't running, or is running with old port settings. Run `docker compose ps`. You need `127.0.0.1:5439->5432/tcp` and `(healthy)`. If not, check `docker-compose.yml` says `ports: ["127.0.0.1:5439:5432"]`, then `docker compose up -d db`.

**`curl` says "Failed to connect" on port 3000**
The dev server isn't running. It holds its terminal, so use a second terminal for curl and psql.

**`{"error":"not_found"}` when sending a request**
`$TOKEN` is empty, stale, or contains the whole URL. Shell variables do not carry over between terminals, and the token is only the part after `/h/`. Check with `echo "[$TOKEN]"`. A token also stops working if the database was wiped or the endpoint expired.

**`TOKEN` comes back as `[null]` when creating an endpoint**
You have reached the cap of 3 active anonymous endpoints per IP. Clear them with `docker compose exec db psql -U hookbox -c "delete from endpoints where owner_id is null"`.

**The endpoint page shows 404s and "Reconnecting..."**
Owned endpoints return 404 to anyone who isn't the owner, including you after logging out or in a private window. Sign in again from `http://localhost:5173`, or create a new endpoint.

**GitHub says `redirect_uri is not associated with this application`**
The callback URL in your OAuth app must be exactly `http://localhost:5173/auth/github/callback`.

**Login returns `{"error":"bad_state"}`**
You started the login from port 3000. Always start it from `http://localhost:5173`.

**Login returns `{"error":"oauth_failed"}`**
The client ID or secret is missing or wrong in the terminal running the server. Check with `echo $GITHUB_CLIENT_ID`.

**My rate-limit test returns all `200`s**
Owned endpoints allow 300 per minute, not 60. Test the 60 limit with an endpoint created by plain `curl` (which is anonymous).

**Replay returns `{"error":"not_found"}` when I'm not logged in**
That is expected for an owned endpoint. The ownership check runs first, so a signed-out request gets `404`. The `sign_in_required` response only appears on anonymous endpoints.

**Replay returns `params/id must be integer`**
`$ID` is empty or has a hidden carriage return from Windows. Reload it with `... | tr -d '\r'` and check with `echo "[$ID]" | cat -A`.

**Replay returns `400` and I can't tell why**
Read the response body: it holds a fixed error code. For `request_failed`, add `req.log.warn({ err }, 'replay failed')` to the catch block in the replay route to see the real cause in the server log. `blocked_address` for a normal site usually means a VPN or filtering DNS is answering with a private address.

**The CLI forwarder exits immediately**
It could not open the stream. Use the latest `cli/listen.ts`, which prints the HTTP status. A `404` means the endpoint is owned, expired, or gone, so use an anonymous one.

**`FST_ERR_DUPLICATED_ROUTE` on startup**
A route was pasted twice. Search the file named in the stack trace (usually `routes/requests.ts`) for the duplicated path and delete one copy.

**`k6: command not found`**
Open a new terminal (or restart WebStorm) so it picks up the updated PATH, or use `"/c/Program Files/k6/k6.exe"`.

**The live stream shows only `: ping` lines**
The stream only pushes requests that arrive while it is connected. Send a new request while it is open, or reconnect with `-H 'Last-Event-ID: <lower id>'` to replay earlier ones. `Last-Event-ID: 0` replays nothing.

**TypeScript errors in `replay.ts` about `res.body`**
Cast the stream: `for await (const chunk of res.body as unknown as AsyncIterable<Buffer>)`.

**TypeScript error `TS2802` in `web/`**
Use `Array.from(byId.values())` instead of spreading a Map iterator, and confirm `web/tsconfig.app.json` has `"target": "ES2022"`.

**CI fails with `Cannot find native binding` (rolldown)**
The lockfile was generated on Windows and lacks Linux bindings. Delete `server/node_modules` and `server/package-lock.json`, run `npm install`, and commit the new lockfile.

**`docker compose exec` fails with `C:/Program Files/Git/...` paths (Git Bash on Windows)**
Git Bash rewrites Unix-style paths before running the command. Prefix the command with `MSYS_NO_PATHCONV=1`, for example `MSYS_NO_PATHCONV=1 docker compose exec app ls -la /app/public`.

**The Docker app returns 404 for `/`**
The server is not serving the web app. Confirm the static-file block is in `server/src/app.ts` before `return app;`, that `@fastify/static` is installed, and rebuild with `docker compose up -d --build` (a plain `up` reuses the old image). Check `docker compose exec app sh -c "grep -c fastifyStatic /app/dist/app.js"` prints 1 or more.

**`docker compose stop app` takes about 10 seconds**
The shutdown handler is not catching SIGTERM, so Docker force-kills the container. Check that `server/src/index.ts` has the `shutdown` function and the `SIGTERM` listener.

**Port 3000 is already in use**
A local `npm run dev` or `npm start` is still running. Stop it with Ctrl+C, or find it with `netstat -ano | grep ":3000.*LISTENING"` and end it with `taskkill //PID <id> //F`.

**`/metrics` returns 404**
You are running an older build. `npm start` runs the compiled `dist/` folder, so run `npm run build` after editing source files, or use `npm run dev`.

## Roadmap

- [x] Spec and non-goals
- [x] Stack, repo scaffold, and config
- [x] Docker Compose and CI
- [x] Data model, migrations, and health check
- [x] Capture endpoint (the hot path)
- [x] Read API with cursor pagination and OpenAPI
- [x] Live updates with Server-Sent Events
- [x] React frontend
- [x] GitHub authentication and ownership
- [x] Rate limits and caps
- [x] Background expiry cleanup
- [x] Replay with SSRF protection
- [x] Test suite and load test
- [x] Observability and graceful shutdown
- [x] Deployment and design docs

### Ideas beyond v1

- **Webhook signature verification:** recompute the HMAC for Stripe or GitHub payloads over the stored raw bytes and show a valid or invalid badge. This is the payoff for storing bodies as `bytea`.
- **Schema drift alerts:** hash each endpoint's JSON key structure and flag requests whose shape changes.
- **AI payload summaries:** send a redacted payload to an LLM API and show a plain-English explanation, with guardrails on what leaves the server.
- **Authenticated CLI:** personal API tokens so the forwarder works for owned endpoints.
- **Replay and endpoint management in the UI:** v1 exposes replay, endpoint deletion, and your endpoint list through the API only.
- **Postgres full-text search** for non-ASCII bodies.
- **Horizontal scaling:** `pg_notify` event fan-out and Redis-backed rate limits.