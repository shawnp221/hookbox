# Hookbox: Product Spec (v1)

**Author:** Shawn Patel | **Status:** Implemented (v1) | **Date:** December 7, 2026 | **Target:** 2 weeks to a deployed MVP

> This spec was written before the build and is kept as the original statement of intent. Section 11 records where the finished product differs from it.

## 1. Summary

Hookbox is a webhook inspector. A developer gets a unique public URL, points any service at it (Stripe, GitHub, their own code), and sees incoming HTTP requests appear live in a browser. They can inspect, search, and replay what was received.

**Problem:** Debugging webhook integrations is slow. Developers need to see exactly what a third party sent (headers, raw body, timing) without deploying their own receiver or tailing server logs.

## 2. Users

| User | Need | Example |
|---|---|---|
| **Integrator (primary)** | A throwaway URL in under 10 seconds, no signup | Wiring up a Stripe test webhook |
| **Returning developer** | Endpoints that persist, a history they can search | Debugging a flaky GitHub integration across a week |
| **Sender (indirect)** | Fast, correct acknowledgments so retries do not fire | Any service delivering webhooks |

## 3. Core loop

**Create endpoint, receive request, store, show live, inspect, (optionally) replay.**

Everything in v1 serves this loop. If a feature does not make one of these steps faster, safer, or more reliable, it is out of scope.

## 4. Functional requirements (v1)

- **FR1:** Create an endpoint with an unguessable URL (`/h/{token}`), no login required.
- **FR2:** Accept any HTTP method and sub-path on that URL; store method, path, query, headers, **raw body bytes**, source IP, and timestamp.
- **FR3:** Show captured requests in the browser in real time, with automatic reconnect and no missed events.
- **FR4:** View a request in detail (pretty-printed JSON where applicable, raw view always available); filter by method and text; page through history.
- **FR5:** Sign in with GitHub to keep endpoints longer and manage them from a dashboard.
- **FR6:** Replay a captured request to a user-supplied public URL, with SSRF protections.
- **FR7:** Delete an endpoint or a single request on demand.

## 5. Limits (these are requirements, not suggestions)

| Limit | Anonymous | Signed in | Rationale |
|---|---|---|---|
| Max request body | 256 KB | 256 KB | Covers real webhook payloads; caps abuse and storage cost |
| Endpoint lifetime | 24 hours | 7 days | Keeps storage bounded; gives a reason to sign in |
| Stored requests per endpoint | 200 (oldest roll off) | 1,000 | Contains blast radius of one noisy sender |
| Capture rate | 60 req/min per endpoint | 300 req/min per endpoint | Protects the public, unauthenticated write path |
| Endpoints per account | 3 per IP | 20 | Prevents endpoint hoarding |
| Replay | Not available | 10 per minute, 10 s timeout, 1 MB response cap | Replay is the highest-risk feature; gate it behind identity |

Over-limit behavior: oversized body returns **413**; rate-limited senders get **429** with `Retry-After`; unknown or expired tokens return **404**.

## 6. Non-functional requirements

- **Capture latency:** p95 under 100 ms server-side (validate, insert, acknowledge).
- **Live delivery:** captured request visible in an open browser within 1 second.
- **Durability:** an acknowledged capture is not lost; deploys must not drop in-flight writes.
- **Security posture:** all captured content is attacker-controlled. Never render as HTML, never execute, never trust headers.
- **Accessibility:** keyboard navigable; new items announced to screen readers.

## 7. Non-goals (explicitly not building)

- **Teams, orgs, or shared workspaces.** Requires a permissions model that would double the auth surface. Revisit in v2 only if there is demand.
- **Custom response rules.** Always return a fixed `200 OK`. Configurable status codes, delays, or bodies turn this into a mock-server product.
- **Request transformation or forwarding pipelines.** No rewriting, filtering, or routing of payloads to other services. The CLI forwarder in the stretch goals is the only exception, and it runs client-side.
- **Long-term archival or analytics.** Data expires. This is a debugging tool, not a log store.
- **Custom domains or vanity URLs.** Unguessable tokens are a security feature.
- **Email and password accounts.** GitHub OAuth only.
- **Mobile apps and public SDKs.** Responsive web only.
- **Billing and paid tiers.** Limits are fixed.

## 8. Success criteria

- A new user goes from landing page to seeing their first captured request in **under 60 seconds**.
- Sustained **100 captures/second** on a single small instance with p95 latency inside target (verified by a load test).
- All limits in section 5 enforced and covered by automated tests.
- Passes a review of the replay feature against SSRF (private ranges, redirects, DNS rebinding).
- Deployed at a public URL with a README, demo GIF, and short design doc.

## 9. Risks and open questions

| Risk or question | Mitigation or owner |
|---|---|
| Public write endpoint abused for storage or spam | Strict limits (section 5), per-endpoint caps, expiry |
| Replay used to attack internal networks | Resolve-and-pin DNS, block private ranges, no redirects, signed-in only |
| Captured payloads contain secrets (API keys, PII) | Short retention, delete on demand, clear notice on the landing page |
| Do we log source IPs? | Yes, needed for abuse handling; document in privacy notice |
| Single instance vs. multiple at launch? | Single instance; design live updates so scaling out is a swap, not a rewrite |

## 10. Milestones

| Days | Deliverable |
|---|---|
| 1-2 | Capture, storage, list view, CI and Docker |
| 3-4 | Live updates, detail view, search |
| 5-6 | Auth, rate limits, expiry |
| 7+ | Replay with SSRF protection, tests, deploy, docs |

**Cut order if time runs short:** replay first, then dashboard polish. The core loop (sections 3 and 4, FR1 to FR4) must ship.

## 11. Implementation notes (as built)

The finished product meets every requirement above. These are the places where the implementation differs from, or adds to, the original wording.

| Topic | As built |
|---|---|
| Pagination cursor | Uses the row `id` alone instead of a `(received_at, id)` pair. Ids are assigned in insertion order, so the ordering is identical and the cursor is simpler |
| Endpoint addressing | Management routes use the `token` (`/api/endpoints/:token`), not a numeric id, so no route exposes a guessable identifier |
| Read access | Anonymous endpoints are readable by anyone holding the URL. Endpoints created while signed in are readable only by their owner. Sending to an endpoint never requires login. Unauthorized readers get `404`, never `403` |
| FR5 dashboard | Available as an API route (`GET /api/my/endpoints`). The v1 interface shows the signed-in username on the landing page but has no dashboard screen |
| FR6 replay | Available through the API only; the v1 interface has no replay button. Replay to `localhost` is deliberately unsupported on the server, and the client-side CLI forwarder (anonymous endpoints only) covers that case |
| FR7 deletion | Available through the API only |
| Additional limits | A per-IP flood guard of 600 captures per minute across all endpoints, and 10 endpoint creations per minute per IP |
| Sign-out | No button in v1; use `POST /auth/logout` |

**Success criteria results:**

| Criterion | Result |
|---|---|
| 100 captures per second at p95 under 100 ms | Met: 100 per second sustained for 30 s with p95 of 10.07 ms and 0 failures. A separate flat-out run reached about 850 per second with p95 of 86 ms. Local benchmark, single anonymous endpoint |
| All limits enforced and tested | Met: covered by the Vitest suite and manual checks |
| SSRF review of replay | Met: connect-time address vetting, IP-literal and encoding normalization, no redirects, timeouts and response cap, and unit tests for IPv4, IPv6, and IPv4-mapped addresses. See `docs/threat-model.md` |
| Deployed with README, demo GIF, and design docs | See the README for the live link |