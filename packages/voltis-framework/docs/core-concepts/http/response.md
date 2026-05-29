# Response

The `HttpResponse` object is the per-request response builder. It carries the status code, headers, and body, and exposes expressive helpers for JSON, HTML, and text payloads as well as redirects. You reach for it through `context.response` inside a controller action or route handler.

> **Coming soon** — the full Response API reference is being written as part of the upcoming response-focused work.

Until then, the surrounding pages already show `context.response` in action:

- [Request](./request.md) — the read side of the request/response pair, accessed through `context.request`.
- [Controllers](../controllers.md) — every action returns an `HttpResponse`, with `context.response.json(...)` shown throughout.
