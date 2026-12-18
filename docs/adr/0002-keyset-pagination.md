# 0002: Cursor (keyset) pagination instead of offsets

## Context
The request list receives new rows constantly while a person browses it.

## Decision
Return `next_cursor`, the id of the last item, and fetch the next page with `WHERE id < cursor ORDER BY id DESC LIMIT n`, backed by an index on `(endpoint_id, id DESC)`.

## Alternatives considered
Offset pagination (`OFFSET 100`). It shows duplicates or skips rows when new data arrives between page loads, and gets slower on deep pages.

## Consequences
Pages stay correct under live inserts and cost the same at any depth. You can't jump to an arbitrary page number, which this feed does not need.