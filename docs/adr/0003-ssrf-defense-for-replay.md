# 0003: SSRF defenses for replay

## Context
Replay makes the server request a user-chosen URL, which could reach internal services or the cloud metadata address.

## Decision
Allow only http and https, parse with the WHATWG URL class, check IP literals directly, vet every resolved address at connect time and connect to that exact address, never follow redirects, cap time and response size, require sign-in, and return only fixed error codes.

## Alternatives considered
A hostname blocklist (bypassed by decimal IPs, redirects, and DNS rebinding). Removing replay entirely (loses a core feature). Replaying to localhost from the server (hits the server itself).

## Consequences
Replay cannot reach private networks, but also cannot reach legitimate internal targets. Local targets are served by the client-side forwarder instead.