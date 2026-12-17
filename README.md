# Hookbox

A tiny webhook inspector. You get a unique public URL, point any service at it (Stripe, GitHub, your own code), and Hookbox records every request it receives so you can see exactly what was sent, live, in your browser.

> **Status: work in progress.** The core product works end to end: create an endpoint, capture requests byte for byte, watch them arrive live in a React UI, sign in with GitHub for longer retention, and rely on rate limits, caps, and automatic expiry. Request replay (with SSRF protection), tests, observability, and deployment are next. See the [roadmap](#roadmap).

## Why this exists

Debugging a webhook integration is awkward: the sender is a third party, your own server may not be deployed yet, and logs rarely show the raw request. Hookbox is a disposable receiver that stores the full request (method, headers, query, and the **exact body bytes**) so you can inspect it afterward or watch it arrive.

## Features

- Unguessable capture URLs (`/h/<token>`) that accept any HTTP method and sub-path
- Raw request bytes stored exactly as received, so webhook signatures can be verified later
- Live feed over Server-Sent Events, with automatic catch-up after a dropped connection
- Search, method filter, and cursor-paginated history, with JSON pretty-printing in the UI
- Anonymous use with no signup (24-hour endpoints), or GitHub sign-in for 7-day endpoints
- Rate limits, storage caps, and automatic cleanup of expired data

## Try it

Prerequisites: Node.js 22+, Docker with Compose, Git, `curl`, and `jq`.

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

Sign-in is optional locally. Without it everything above still works anonymously.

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

## How it works

```
 Third-party service                      Browser (React app)
        |                                       |
        | POST /h/<token>/...                   | GET /api/endpoints/<token>/requests
        |                                       | GET /api/endpoints/<token>/stream  (live)
        |                                       | GET /auth/github, /api/me
        v                                       v
 +------------------------------------------------------------+
 |                   Fastify server (Node)                    |
 |                                                            |
 |  Capture route (public)         API routes (owner checks)  |
 |   1. body > 256 KB?  -> 413     list / detail / delete     |
 |   2. IP flooding?    -> 429     live stream (SSE)          |
 |   3. token valid?    -> 404     create / manage endpoints  |
 |   4. endpoint rate?  -> 429     GitHub OAuth, sessions     |
 |   5. INSERT into Postgres                                  |
 |   6. publish event on bus  -->  stream subscribers         |
 |   7. trim old rows (async)                                 |
 |   8. reply 200 "OK"                                        |
 +----------------------------+-------------------------------+
                              |
              PostgreSQL: users, sessions,
              endpoints, captured_requests
                              ^
              cleanup job: deletes expired endpoints
```

The capture path is deliberately short. Webhook senders retry or give up on slow responses, so the handler does the minimum and acknowledges. Browsing, streaming, and housekeeping all happen elsewhere.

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

| Endpoint type | Who can read it | Who can send to it |
|---|---|---|
| **Anonymous** (created signed out) | Anyone who has the URL | Anyone |
| **Owned** (created signed in) | Only the owner | Anyone |

Sending to a capture URL never requires login, because third-party services cannot log in. Anyone who isn't allowed to read an endpoint gets `404`, never `403`, so the API doesn't reveal which tokens exist. All of this goes through a single `authorize()` function that every route uses.

### Limits and abuse protection

The capture URL is public and writes to the database, so several layers protect it.

| Layer | What it does |
|---|---|
| Body cap | Bodies over 256 KB are rejected with `413` before they reach the handler |
| Per-IP flood guard | 600 captures per minute per IP across all endpoints, checked before any database work |
| Per-endpoint rate limit | 60 per minute (anonymous) or 300 per minute (owned), `429` with `Retry-After` |
| Rolling storage cap | Only the newest 200 (anonymous) or 1,000 (owned) requests are kept per endpoint |
| Endpoint caps | 3 active anonymous endpoints per IP, 20 per signed-in account, plus 10 creations per minute per IP |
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

## Limits summary

| Limit | Anonymous | Signed in |
|---|---|---|
| Max request body | 256 KB | 256 KB |
| Endpoint lifetime | 24 hours | 7 days |
| Stored requests per endpoint | 200 (oldest roll off) | 1,000 |
| Capture rate | 60 per minute per endpoint | 300 per minute per endpoint |
| Active endpoints | 3 per IP | 20 per account |
| List page size | 100 max | 100 max |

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
| `DATABASE_URL` | `postgres://hookbox:hookbox@localhost:5439/hookbox` | Postgres connection string |
| `PUBLIC_URL` | `http://localhost:3000` | Base URL for capture links and the OAuth redirect. Use `http://localhost:5173` in development when signing in |
| `NODE_ENV` | unset | `production` enables secure cookies |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | empty | GitHub OAuth app credentials (required only for sign-in) |
| `ANON_CAPTURE_PER_MIN` | `60` | Capture rate for anonymous endpoints |
| `USER_CAPTURE_PER_MIN` | `300` | Capture rate for owned endpoints |
| `IP_FLOOD_PER_MIN` | `600` | Per-IP capture flood guard |

The rate variables exist so tests and load tests can raise them. The default database credentials are for local development only.

## Security notes

- Everything captured is attacker-controlled input. It is stored as bytes and displayed as plain text, never HTML.
- Anonymous endpoints are readable by anyone who has the URL. Treat the URL like a password and do not send real secrets to it. Captured payloads can contain secrets, so delete endpoints you no longer need.
- Session cookies are `httpOnly` and `SameSite=Lax`, and `Secure` in production. Only a hash of each session id is stored.
- The dev database is bound to `127.0.0.1`, so it is not reachable from your network.
- The server runs with `trustProxy: true`, so it believes the `X-Forwarded-For` header. That is correct behind a trusted reverse proxy and spoofable if the app is exposed directly, which would let a client dodge IP-based limits. Only deploy it behind a proxy you trust.
- Rate-limit counters live in server memory. They reset on restart and are not shared between instances.
- Never commit `.env` files, the GitHub client secret, or production database URLs. If a real secret is ever committed, revoke it first, because deleting the file does not remove it from git history.

## Project structure

```
hookbox/
  docker-compose.yml              Postgres for local development
  .github/workflows/ci.yml        Typecheck, migrate, and test on every push
  server/
    migrations/001_init.sql       Schema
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
      jobs.ts                     Expired-data cleanup
      routes/
        endpoints.ts              Create, get, delete, and list your endpoints
        capture.ts                The public capture route
        requests.ts               List, detail, and delete captured requests
        stream.ts                 Live Server-Sent Events feed
        auth.ts                   GitHub OAuth, /api/me, logout
  web/
    vite.config.ts                Dev proxy to the API
    src/
      api.ts                      Typed fetch helpers
      hooks.ts                    useLiveRequests: history plus live events, merged by id
      App.tsx                     Landing page, endpoint page, detail pane
      App.css                     Responsive, dark-mode-aware styles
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
| `npm test` | Run tests (none yet) |

Run in `web/`:

| Script | What it does |
|---|---|
| `npm run dev` | Start the Vite dev server on port 5173 |
| `npm run build` | Type-check and build the production bundle |

## Continuous integration

GitHub Actions runs on every push and pull request. It starts a throwaway Postgres container, installs dependencies, type-checks, applies migrations, and runs the tests. The CI database password is stored as the repository secret `CI_DB_PASSWORD`.

## Troubleshooting

**`password authentication failed for user "hookbox"`**
The app is reaching a different Postgres than the Docker one. Usually a Postgres installed on Windows owns port 5432, which is why this project maps Docker to **5439**. Check for stale overrides with `echo $DATABASE_URL`, or reset the Docker volume (this deletes local data): `docker compose down -v && docker compose up -d db`.

**`ECONNREFUSED` on port 5439**
The database container isn't running, or is running with old port settings. Run `docker compose ps`. You need `127.0.0.1:5439->5432/tcp` and `(healthy)`. If not, check `docker-compose.yml` says `ports: ["127.0.0.1:5439:5432"]`, then `docker compose up -d db`.

**`curl` says "Failed to connect" on port 3000**
The dev server isn't running. It holds its terminal, so use a second terminal for curl and psql.

**`{"error":"not_found"}` when sending a request**
`$TOKEN` is empty, stale, or contains the whole URL. Shell variables do not carry over between terminals, and the token is only the part after `/h/`. Check with `echo "[$TOKEN]"`. A token also stops working if the database was wiped or the endpoint expired.

**The endpoint page shows 404s and "Reconnecting..."**
Owned endpoints return 404 to anyone who isn't the owner, including you after logging out or in a private window. Sign in again from `http://localhost:5173`, or create a new endpoint.

**GitHub says `redirect_uri is not associated with this application`**
The callback URL in your OAuth app must be exactly `http://localhost:5173/auth/github/callback`.

**Login returns `{"error":"bad_state"}`**
You started the login from port 3000. Always start it from `http://localhost:5173`.

**Login returns `{"error":"oauth_failed"}`**
The client ID or secret is missing or wrong in the terminal running the server. Check with `echo $GITHUB_CLIENT_ID`.

**My rate-limit test returns all `200`s**
Owned endpoints allow 300 per minute, not 60. Test the 60 limit with an endpoint created by plain `curl` (which is anonymous). If creating one returns `null`, you've reached the 3-anonymous-endpoints-per-IP cap.

**The live stream shows only `: ping` lines**
The stream only pushes requests that arrive while it is connected. Send a new request while it is open, or reconnect with `-H 'Last-Event-ID: <lower id>'` to replay earlier ones. `Last-Event-ID: 0` replays nothing.

**TypeScript error `TS2802` in `web/`**
Use `Array.from(byId.values())` instead of spreading a Map iterator, and confirm `web/tsconfig.app.json` has `"target": "ES2022"`.

**CI fails with `Cannot find native binding` (rolldown)**
The lockfile was generated on Windows and lacks Linux bindings. Delete `server/node_modules` and `server/package-lock.json`, run `npm install`, and commit the new lockfile.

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
- [ ] Replay with SSRF protection
- [ ] Test suite and load test
- [ ] Observability and graceful shutdown
- [ ] Deployment and design docs