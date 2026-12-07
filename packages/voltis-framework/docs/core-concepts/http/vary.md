# The Vary header

The `Vary` response header tells caches **which request headers a response's content depends on**. A response negotiated on `Accept` (JSON for an API client, HTML for a browser), compressed per `Accept-Encoding`, or CORS-scoped per `Origin` is not a single cacheable artefact — its body changes with those request headers. `Vary` is how the response declares that, so a shared cache or CDN keys on the right headers instead of serving one client's representation to another.

Voltis treats `Vary` as an **accumulating** header: contributions from CORS, content negotiation, and (later) compression merge into one canonical value instead of overwriting each other. The framework sets it automatically where it does the negotiating; you set it yourself when *you* do.

```typescript
// A response whose body depends on a request header declares it:
context.response.json(payload).vary("Accept-Language");
```

---

## At a glance

- `response.vary(...names)` — accumulate one or more header names into `Vary`. Merges with whatever is already there; never overwrites. Fluent (`returns this`).
- `response.getVary()` — the accumulated names as `readonly string[]`: `["*"]` when wildcard, the names in order otherwise, or `[]` when absent.
- **Auto-set by the framework:** content negotiation adds `Accept`; CORS adds `Origin`; reading or writing the session adds `Cookie`.
- **`*` is the nuclear option** — collapses the header to a bare `Vary: *` (uncacheable by shared caches) and sticks.
- Header names are **de-duplicated case-insensitively**; an empty set **omits the header** entirely.
- **Preserved on `304 Not Modified`.**

---

## Why Vary matters

A shared cache keyed on the URL alone will happily store the first response it sees and replay it to everyone. If that response's body depended on a request header, the cache now serves the wrong thing:

- A `GET /article` answered as **JSON** for `Accept: application/json` gets cached, then served as JSON to a browser that asked for **HTML**.
- A response **gzip-compressed** for `Accept-Encoding: gzip` gets served as raw gzip bytes to a client that can't decode them.
- A **CORS** response with `Access-Control-Allow-Origin: https://app.example.com` gets served to a request from `https://evil.example.com`.

`Vary: Accept` / `Vary: Accept-Encoding` / `Vary: Origin` tell the cache to include those request headers in its cache key, so each variant is stored and served separately.

---

## Setting Vary — `response.vary()`

`vary()` adds header names and **accumulates** — the defining behaviour. Calling it repeatedly, or from different layers of the stack, merges into one header rather than clobbering:

```typescript
context.response
    .json(payload)
    .vary("Accept-Language")   // → Vary: Accept-Language
    .vary("X-Custom");         // → Vary: Accept-Language, X-Custom
```

Several names in one call work too: `response.vary("Accept-Language", "X-Custom")`. Names are trimmed and de-duplicated case-insensitively, and the call returns `this` for chaining.

This is the **only** sanctioned way to set `Vary`. Do not use `setHeader("Vary", ...)` — see [Pitfalls](#pitfalls-and-must-knows).

## Reading Vary — `response.getVary()`

`getVary()` returns the accumulated names, useful in middleware that needs to inspect or react to what has been declared:

```typescript
context.response.getVary();   // ["Accept", "Origin"]  (or ["*"], or [])
```

---

## What Voltis sets automatically

You rarely call `vary()` by hand, because the framework sets it wherever *it* does the negotiating:

| Source | Adds | When |
| --- | --- | --- |
| `context.respondTo({...})` | `Accept` | a representation is chosen |
| `.produces(...)` route gate | `Accept` | a gated route passes the `Accept` check |
| Negotiated error responses | `Accept` | a `404` / `406` / `422` / `500` is rendered as JSON or HTML based on `Accept` |
| CORS | `Origin` | it writes `Access-Control-*` headers **and** the allowed origin is not `*` |
| CORS preflight | `Origin`, `Access-Control-Request-Method` (and `Access-Control-Request-Headers` when requested) | on every preflight response |
| The fallback route | `Accept` | it answers a page request, since the same path answers any other request with the `404` ([Routing — The fallback route](../routing.md#the-fallback-route)) |
| The redirect back after a failed form validation | `Accept` | the browser's form is redirected, since a script posting the same form gets the `422` |
| The session | `Cookie` | your code read or wrote the request's session (`context.session`), and the response is also kept out of shared caches ([Sessions — Security](../../session/security.md#caching)) |

A plain response that does **not** negotiate — a handler that just returns `context.response.json(...)` with no `respondTo` / `.produces()` and no error — carries **no** `Vary` header. The framework does not blanket-stamp it (that would needlessly fragment cache keyspace).

> **The gap to know about:** the framework can only auto-set `Vary` for *its own* negotiation paths. If you negotiate by hand — branching on `request.wantsJson()` / `acceptsJson()` / `prefers()` and returning different representations yourself — you must add `response.vary("Accept")`. See [Pitfalls](#pitfalls-and-must-knows).

---

## The `*` wildcard

`Vary: *` is the nuclear option: it tells shared caches the response is **effectively uncacheable** — no request can be served from a shared cache, because the response is declared to depend on dimensions beyond the request headers. It is a legitimate but heavy value, so it is treated specially:

- Once `*` is set, it **overrides** every named header — the header collapses to a bare `Vary: *` (emitting `Vary: *, Accept` would be nonsensical).
- It is **sticky**: a later `vary("Accept")` cannot clear it.

```typescript
context.response.vary("Accept").vary("*");   // → Vary: *
context.response.vary("*").vary("Accept");   // → Vary: *
```

It is **not** the default — you only get `*` by asking for it explicitly.

---

## Vary and `304 Not Modified`

RFC 9110 §15.4.5 requires a `304` to carry the same `Vary` the full `200` would have. Voltis preserves it automatically: `response.notModified()` strips representation headers (`Content-Type`, `Content-Length`, …) but deliberately keeps `Vary` (along with `ETag`, `Last-Modified`, `Cache-Control`). No action needed on your part.

## Vary and `Cache-Control`

- `Cache-Control: no-store` makes `Vary` moot — the response is never stored, so there is no cache key to vary. (You don't need to remove `Vary`; it's simply irrelevant.)
- `Cache-Control: private` still honours `Vary` — the response may be stored by the browser's *private* cache, which uses `Vary` to key its own copies.

---

## Pitfalls and must-knows

- **Use `vary()`, never `setHeader("Vary", ...)`.** `setHeader` overwrites: a raw set after another layer's `vary()` silently discards that layer's value (e.g. you clobber CORS's `Vary: Origin`). `vary()` is the only path that merges. This is exactly the "last writer wins" bug the accumulating API exists to prevent.

- **Manual negotiation needs a manual `vary("Accept")`.** This is the one gap to internalise. The framework auto-varies `respondTo`, `.produces()`, and negotiated errors — but it cannot see into a handler that branches on `Accept` itself:

  ```typescript
  // Hand-rolled negotiation — the framework can't know this varies on Accept,
  // so YOU must declare it, or a shared cache will mis-serve the variants.
  if (context.request.wantsJson())
  {
      return context.response.json(payload).vary("Accept");
  }

  return context.response.html(renderPage(payload)).vary("Accept");
  ```

  Prefer `context.respondTo({...})` where you can — it sets `Vary: Accept` for you.

- **Don't over-vary.** Every header you add to `Vary` multiplies the shared-cache keyspace, lowering hit rate. `Vary: User-Agent` is effectively `Vary: *` in practice (near-unbounded distinct values) and should be avoided. Vary only on headers that genuinely change the *representation*.

- **Compression (`Accept-Encoding`) is not supported yet.** Voltis has no built-in response compression — it's on the roadmap for one day. When it lands it will set `Vary: Accept-Encoding` automatically via `vary()`.

- **Casing is cosmetic.** Names are de-duplicated case-insensitively and emitted in first-seen casing. `Vary: accept` and `Vary: Accept` are equivalent on the wire — caches compare field-names case-insensitively (RFC 9110 §12.5.5), so don't rely on a particular casing.

---

## Related

- [Caching and conditional requests](./caching.md) — `ETag`, `Cache-Control`, and the `304` path that preserves `Vary`.
- [Content Negotiation](./content-negotiation.md) — `respondTo` / `.produces()` / `wantsJson`, the negotiation that auto-sets `Vary: Accept`.
- [CORS](./cors.md) — sets `Vary: Origin` (and the preflight variants) so cross-origin responses cache correctly per origin.
- [Sessions](../../session/index.md) — the session adds `Vary: Cookie` to every response whose request used it, or that carries its CSRF token.
- [Response](./response.md) — the full `context.response` builder that `vary()` / `getVary()` live on.
- [Production builds](../../deployment/production-builds.md) — the minification rules; `VaryHeader` is a minification-safe value type.
