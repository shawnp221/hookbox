# 0001: Server-Sent Events instead of WebSockets

**Status:** Accepted | **Date:** 2026-12-18

## Context

Hookbox shows captured requests in the browser as they arrive. Data only ever flows from the server to the browser: the viewer never sends anything back over the live channel. Webhooks arrive at unpredictable times, viewers' connections drop (laptop sleep, flaky Wi-Fi, server deploys), and a viewer who reconnects must not miss requests that arrived in the gap. The app should also work through ordinary HTTP infrastructure such as proxies and load balancers, and be simple enough to run as a single container.

## Decision

Use **Server-Sent Events (SSE)** for the live feed (`GET /api/endpoints/:token/stream`).

- **Event ids are the database row ids.** The browser's built-in `EventSource` reconnects automatically and sends the last id it saw in a `Last-Event-ID` header.
- **Subscribe, then replay, then flush.** On connect the server subscribes to new events and buffers them, replays missed rows from Postgres (up to 500), then flushes the buffer, de-duplicating by id. No event can fall into the gap between replay and live delivery, and none is delivered twice.
- **A heartbeat comment (`: ping`) every 15 seconds** keeps proxies and load balancers from closing an idle connection, and `X-Accel-Buffering: no` stops buffering proxies from holding events back.
- **An in-process event bus** carries events from the capture handler to open streams.
- **Graceful shutdown closes open streams**, since long-lived connections would otherwise block the server from exiting. Clients reconnect and catch up.
- The web app loads history over REST and merges live events into the same list by id.

## Alternatives considered

**WebSockets.** A bidirectional channel is more than this feature needs. It would require hand-written reconnection, heartbeat, and resume logic that SSE provides for free, and its upgrade handshake is less friendly to some proxies.

**Polling or long polling.** Simple, but wasteful (most polls return nothing) and visibly laggy. It also gives no natural catch-up point.

**Redis pub/sub or Postgres `LISTEN/NOTIFY` for event fan-out.** Needed only when running more than one server instance. It is documented as the scale-out path, and deferred because it adds moving parts a single instance does not need.

## Consequences

**Positive**

- Plain HTTP, with reconnection and catch-up handled by the browser and a few lines of server code.
- Simple to test with `curl -N`, including catch-up with `-H 'Last-Event-ID: ...'`.
- No extra infrastructure: one process, one database.

**Negative and trade-offs**

- The channel is one-way. Any future feature that needs client-to-server messages on the same connection would use ordinary REST calls or revisit this decision.
- The in-process bus works for a single instance only. Running several requires publishing capture events through Postgres `pg_notify` and having each instance `LISTEN`.
- Browsers limit concurrent HTTP/1.1 connections per host, so many tabs open on the same site can exhaust the limit. HTTP/2, which most hosts provide, removes this in practice.
- Catch-up replays at most 500 events, so a viewer offline through a very large burst would need to reload history over REST.
- Idle-connection timeouts on a hosting platform must exceed the 15-second heartbeat, and free hosting tiers that sleep when idle will drop the stream until the next request wakes them.

**Revisit this decision if** the live channel needs to carry client messages, or if the service must run on multiple instances (switch the bus to `LISTEN/NOTIFY` first, since SSE itself still fits).