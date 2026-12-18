# Hookbox User Guide

Hookbox gives you a temporary web address that records every HTTP request sent to it. Point a webhook at that address, and you can see exactly what arrived: the method, headers, query string, and the raw body, live, as it happens.

This guide is for people **using** Hookbox. If you want to run or modify it, see the [README](../README.md).

Throughout this guide, `https://<your-host>` stands for wherever Hookbox is running. If you are running it on your own machine, that is `http://localhost:3000` (Docker) or `http://localhost:5173` (development mode).

## Contents

1. [What Hookbox is for](#1-what-hookbox-is-for)
2. [Quick start](#2-quick-start)
3. [The endpoint page](#3-the-endpoint-page)
4. [Connecting a real service](#4-connecting-a-real-service)
5. [Sending test requests with curl](#5-sending-test-requests-with-curl)
6. [Searching and filtering](#6-searching-and-filtering)
7. [Signing in](#7-signing-in)
8. [Replaying a request](#8-replaying-a-request)
9. [Forwarding requests to your own computer](#9-forwarding-requests-to-your-own-computer)
10. [Managing and deleting data](#10-managing-and-deleting-data)
11. [Limits](#11-limits)
12. [Privacy and safety](#12-privacy-and-safety)
13. [Troubleshooting](#13-troubleshooting)
14. [Command cheat sheet](#14-command-cheat-sheet)

## 1. What Hookbox is for

Use it when you need to answer "what exactly did that service send me?"

- **Building an integration** before your own server exists. Point Stripe, GitHub, Slack, or any service at a Hookbox URL and look at the real payloads.
- **Debugging** a webhook that your own server rejects. Compare what was sent with what your code expected.
- **Testing** your own code that makes HTTP calls, by sending its requests to a Hookbox URL and checking the result.
- **Learning** what a service's webhooks look like, including the headers.

Hookbox is a debugging tool, not a log archive. Everything it stores is deleted automatically after 24 hours (anonymous) or 7 days (signed in).

## 2. Quick start

1. Open Hookbox in your browser and click **Create endpoint**.
2. You land on a page that shows your **capture URL**, which looks like `https://<your-host>/h/AbC123xyz...`. Click **Copy**.
3. Send a request to it. From a terminal:

```bash
curl -X POST "https://<your-host>/h/<your-token>" \
  -H 'content-type: application/json' \
  -d '{"hello": "world"}'
```

The command prints `OK`, and the request appears on the page within a second, with no refresh.

4. Click the request in the list to see its headers, query string, and body.

That is the whole loop: **create, copy, send, watch**. You do not need an account.

## 3. The endpoint page

```
 +----------------------------------------------------------+
 |  Endpoint                                                |
 |  https://<your-host>/h/<token>   [Copy]   Live           |
 |                                                          |
 |  Method [All v]   Search [ path, header, or body text ]  |
 |                                                          |
 |  +---------------------+  +---------------------------+  |
 |  | POST /stripe        |  | POST /stripe              |  |
 |  |  12:01:04 . 22 B    |  | Headers                   |  |
 |  | PUT  /              |  |   { ... }                 |  |
 |  |  12:00:51 . 10 B    |  | Query                     |  |
 |  | [Load more]         |  |   { "x": "1" }            |  |
 |  +---------------------+  | Body        [Raw]         |  |
 |        request list       |   { "hello": "world" }    |  |
 |                           +---------------------------+  |
 +----------------------------------------------------------+
```

| Part | What it does |
|---|---|
| **Capture URL and Copy** | The address you give to other services. The part after `/h/` is your **token**, and it works like a password. |
| **Live / Reconnecting...** | Shows whether the live feed is connected. If your connection drops, the badge changes and the page reconnects on its own. Anything sent while you were disconnected appears when it reconnects. |
| **Method filter** | Show only GET, POST, PUT, PATCH, or DELETE requests. |
| **Search box** | Find requests by text. See [section 6](#6-searching-and-filtering). |
| **Request list** | Newest first. Each row shows the method, the path after your token, the time, and the body size in bytes. New requests appear at the top. |
| **Load more** | Appears when there are older requests. Click to load the next 50. |
| **Detail pane** | Appears when you click a row. Shows **Headers**, **Query** (the `?key=value` parts), and **Body**. |
| **Pretty / Raw** | Pretty prints JSON bodies with indentation. Raw shows the body exactly as it was received. If the body is not text (an image, for example), Hookbox shows its size and the Base64 encoding instead. |

Everything shown is displayed as plain text. If someone sends a request containing HTML or JavaScript, you will see the code itself and it will not run.

If the page says "Waiting for requests", nothing has arrived yet. Send one with curl using the URL at the top.

## 4. Connecting a real service

The recipe is the same for every service: find its webhook setting, paste your capture URL, and trigger an event.

**Stripe**

1. In the Stripe Dashboard, open **Developers, Webhooks**, and add an endpoint.
2. Paste your capture URL as the endpoint URL and choose the events to send.
3. Use "Send test webhook" and watch it appear in Hookbox.

**GitHub**

1. In a repository, open **Settings, Webhooks, Add webhook**.
2. Paste your capture URL as the Payload URL and set the content type to `application/json`.
3. Choose which events to send, then push a commit or open an issue.

**Anything else**

Paste the capture URL wherever a "webhook URL" or "callback URL" is requested. You can also add a path (`.../h/<token>/orders/created`), and Hookbox records it, which helps tell different event types apart.

Good to know:

- Hookbox always answers **`200 OK`**, so the sender treats delivery as successful. It cannot simulate failures or custom responses.
- Hookbox accepts **any** HTTP method, including GET, PUT, and DELETE.
- Use `https://` for real services. Many refuse plain `http://`.
- A service that cannot reach your address (for example, a Hookbox running on `localhost`) will fail to deliver. Services on the internet cannot see your laptop. Use a deployed Hookbox for real services.
- Because Hookbox stores the **exact bytes** it received, you can use a captured request to check a webhook signature the way your own code would.

## 5. Sending test requests with curl

```bash
URL="https://<your-host>/h/<your-token>"

# JSON body
curl -X POST "$URL" -H 'content-type: application/json' -d '{"order": 42}'

# A path and query string
curl -X POST "$URL/orders/created?source=shop"

# Form data
curl -X POST "$URL" -d 'name=Ada&role=engineer'

# Custom headers
curl -X POST "$URL" -H 'X-Signature: abc123' -d 'payload'

# Other methods
curl -X PUT "$URL/item/7" -d 'updated'
curl -X DELETE "$URL/item/7"
curl "$URL/ping"

# A file (sent exactly as is)
curl -X POST "$URL/upload" --data-binary @photo.png -H 'content-type: image/png'
```

Single quotes around JSON keep your shell from changing it. On Windows PowerShell, use `curl.exe` instead of `curl`, and double quotes with escaping, or use Git Bash.

## 6. Searching and filtering

**Method filter.** Pick a method from the dropdown to show only that kind of request.

**Search box.** Type text and the list narrows to requests that contain it, ignoring upper and lower case. It checks three places:

- the **path** (for example `stripe`)
- the **headers** (for example a header name or value)
- the **body** (for example an order id)

Notes:

- Searching waits about a third of a second after you stop typing.
- The search runs on the server, so **new requests do not appear live while a search is active**. Clear the box to resume the live feed.
- Body search matches plain ASCII text. Characters outside ASCII, such as accented letters or emoji, will not match.
- Results are limited to 50 per page, with **Load more** for older matches.

## 7. Signing in

Signing in is optional. It gives you longer retention and more room.

| | Anonymous | Signed in |
|---|---|---|
| Endpoint lifetime | 24 hours | 7 days |
| Stored requests per endpoint | 200 | 1,000 |
| Captures per minute per endpoint | 60 | 300 |
| Endpoints at once | 3 per network address | 20 |
| Who can **read** the endpoint | Anyone with the URL | Only you |
| Replay a request | No | Yes |

**To sign in:** on the landing page, click **Sign in with GitHub** and approve the request. You come back to Hookbox, and the page says "Signed in as your-username". Hookbox only asks for your public GitHub profile and never sees your GitHub password.

Endpoints you create **while signed in** belong to you. Anyone else who opens the page gets nothing, but **services can still send to it**, because capture never requires a login.

**To sign out:** the v1 interface has no sign-out button. Open your browser's developer tools console (F12, then **Console**) and run:

```js
fetch('/auth/logout', { method: 'POST' }).then(() => location.reload())
```

## 8. Replaying a request

Replay sends a captured request again, to a web address you choose. It uses the original method, headers, and exact body. It is useful for re-testing your own server with a real captured payload.

Replay is available **through the API only** in v1 (there is no button yet), and you must be signed in.

1. Sign in, then find your session cookie. In your browser, press F12, open **Application, Cookies**, and copy the value of the cookie named `sid`. Treat it like a password.
2. Find the request id. Open a request in the list, or list them:

```bash
curl -s -H "Cookie: sid=$SID" "https://<your-host>/api/endpoints/$TOKEN/requests" | jq '.items[] | {id, method, path}'
```

3. Replay it:

```bash
curl -s -H "Cookie: sid=$SID" -H 'content-type: application/json' \
  -d '{"url":"https://example.com/webhook"}' \
  "https://<your-host>/api/endpoints/$TOKEN/requests/$ID/replay"
```

The response shows what the target answered:

```json
{ "status": 200, "truncated": false, "body_preview": "<first 4,096 characters of the reply>" }
```

**What replay will refuse.** To protect the server, replay only contacts **public** websites over `http` or `https`. It will not contact `localhost`, private network addresses, or internal services, and it does not follow redirects. You get one of these error codes:

| Error | Meaning |
|---|---|
| `blocked_address` | The address is private, local, or internal |
| `scheme_not_allowed` | The address does not start with `http://` or `https://` |
| `invalid_url` | The address is not a valid URL |
| `request_failed` | The target could not be reached or timed out |
| `sign_in_required` | You are not signed in |
| `rate_limited` | More than 10 replays in a minute. Wait and retry |

To send a request to something on your own computer, use the forwarder in the next section.

## 9. Forwarding requests to your own computer

Services on the internet cannot reach `localhost`, and Hookbox's server cannot either. The forwarder solves this from your side: it runs on your computer, watches your Hookbox endpoint, and passes each captured request to a local server.

Requirements: Node.js 22 or newer, and a copy of the Hookbox repository. It works with **anonymous** endpoints only.

```bash
cd server
npx tsx cli/listen.ts <token> http://localhost:4000 https://<your-host>
```

| Argument | Meaning |
|---|---|
| `<token>` | Only the part after `/h/` |
| `http://localhost:4000` | Where your own app is listening |
| `https://<your-host>` | Where Hookbox runs (optional, default `http://localhost:3000`) |

It prints `Listening on ...` and then one line per request, such as `POST /stripe -> http://localhost:4000`. If your app is not running, it prints a warning and keeps going. If the connection drops, it reconnects after 3 seconds.

The forwarder sends the method, path, body, and content type. If your app also checks headers (such as a signature header), forward the originals by replacing the `headers: { ... }` line in `cli/listen.ts` with the original headers minus a few connection-specific ones:

```ts
const skip = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'x-forwarded-for', 'x-forwarded-proto']);
const headers = Object.fromEntries(
  Object.entries(d.headers as Record<string, string | string[]>)
    .filter(([k]) => !skip.has(k))
    .map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v]),
);
```

## 10. Managing and deleting data

The v1 interface covers creating and viewing. Deleting and listing your endpoints is done through the API. Replace `$SID` with your session cookie for endpoints you own. Anonymous endpoints need no cookie.

```bash
# Delete one captured request
curl -X DELETE -H "Cookie: sid=$SID" "https://<your-host>/api/endpoints/$TOKEN/requests/$ID"

# Delete a whole endpoint and everything captured on it
curl -X DELETE -H "Cookie: sid=$SID" "https://<your-host>/api/endpoints/$TOKEN"

# List your own active endpoints (signed in)
curl -s -H "Cookie: sid=$SID" "https://<your-host>/api/my/endpoints" | jq
```

Expired endpoints stop working immediately and are removed from the database within about five minutes. If an endpoint may have captured something sensitive, delete it as soon as you are done.

## 11. Limits

| Limit | Value | What you see when exceeded |
|---|---|---|
| Request body size | 256 KB | `413` |
| Requests per minute to one endpoint | 60 (anonymous), 300 (signed in) | `429` with a `Retry-After` header saying how many seconds to wait |
| Requests per minute from one network address, all endpoints | 600 | `429` |
| Stored requests per endpoint | 200 (anonymous), 1,000 (signed in) | Oldest are removed automatically as new ones arrive |
| Active endpoints | 3 per network address (anonymous), 20 per account | `429`, "Endpoint limit reached" on the landing page |
| New endpoints per minute from one address | 10 | `429` |
| Replays per minute | 10 | `429` |
| Endpoint lifetime | 24 hours (anonymous), 7 days (signed in) | `404` after expiry |

A sender that hits a rate limit receives `429`. Many services will retry later on their own.

## 12. Privacy and safety

- **The URL is the password.** Anyone who has an anonymous endpoint's URL can read everything sent to it. Do not post it publicly.
- **Do not send real secrets.** Webhook payloads often contain customer data, tokens, and keys. Use test mode wherever a service offers one.
- **Signed-in endpoints are private.** Only you can read them. Anyone can still send to them.
- **Data is temporary.** It is deleted automatically when the endpoint expires, and you can delete it earlier.
- **What Hookbox records:** the request method, path, query, headers, body, the sender's network address, and the time.
- **Display safety:** payloads are always shown as plain text, so malicious content cannot run in your browser.
- **Logs:** the server's own logs never contain your token, headers, cookies, or request bodies.
- **Sign-in:** Hookbox uses GitHub sign-in and never handles a password. Your session cookie cannot be read by page scripts.

## 13. Troubleshooting

**Nothing appears after I send a request.**
Check that the URL is exactly the one on the page, including everything after `/h/`. Run `curl -i <url>` and read the status: `200` means it was stored, `404` means the token is wrong or expired, and `429` means you are sending too fast. Make sure you are looking at the same endpoint's page.

**The page shows "Reconnecting..." and stays empty.**
For an endpoint you own, this means you are signed out or signed in as someone else, so sign in again. If the endpoint expired, create a new one. It can also mean your network dropped, and it recovers by itself.

**I get `404 not_found` when I use my token in a command.**
In a terminal, shell variables do not carry over between windows. Check with `echo "[$TOKEN]"`. The token is only the part after `/h/`, not the whole URL.

**"Endpoint limit reached."**
You have 3 active anonymous endpoints from your network address. Delete one, wait for one to expire, or sign in to raise the limit to 20.

**A request is missing from a long list.**
Only the newest 200 (anonymous) or 1,000 (signed in) requests are kept per endpoint. Older ones are removed automatically.

**Search does not find text I can see in the body.**
Search matches plain ASCII only. For text with accents or emoji, scroll the list or use the method filter instead. Search also pauses live updates, so clear the box to see new requests.

**Replay says `blocked_address`.**
The target is private, local, or internal, which replay will not contact on purpose. Use a public address, or use the forwarder for `localhost`.

**The forwarder exits immediately with "Could not open the stream".**
The endpoint is owned by an account, expired, or does not exist. Use an anonymous endpoint, and check the token.

**A service says it cannot reach my URL.**
If Hookbox is running on your own machine, the internet cannot reach it. Use a deployed instance for real services.

## 14. Command cheat sheet

```bash
BASE=https://<your-host>

# Create an anonymous endpoint
TOKEN=$(curl -s -X POST $BASE/api/endpoints | jq -r .token)

# Send something to it
curl -X POST "$BASE/h/$TOKEN/test" -d 'hello'

# List what was captured (newest first)
curl -s "$BASE/api/endpoints/$TOKEN/requests" | jq

# Filter and search
curl -s "$BASE/api/endpoints/$TOKEN/requests?method=POST&q=hello" | jq

# Get one request in full
curl -s "$BASE/api/endpoints/$TOKEN/requests/$ID" | jq

# Watch live in the terminal (Ctrl+C to stop)
curl -N "$BASE/api/endpoints/$TOKEN/stream"

# Delete the endpoint and everything on it
curl -X DELETE "$BASE/api/endpoints/$TOKEN"

# Check the service is up
curl $BASE/healthz
```

For endpoints you own, add `-H "Cookie: sid=$SID"` to the read, delete, and replay commands. Interactive API documentation is available at `https://<your-host>/docs`.