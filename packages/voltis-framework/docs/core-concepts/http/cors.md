# CORS

Cross-Origin Resource Sharing (CORS) controls which browser origins can call your Voltis HTTP endpoints.

Voltis includes first-party CORS support in the HTTP layer. It handles browser preflight requests, adds the correct response headers to normal requests, and lets you override policy per route or route group when needed.

---

## Middleware stack placement

CORS is **registered internally** by the framework as global middleware in the **before** position: it runs before any middleware you add with `app.middleware(...)`. You do **not** register a CORS middleware class in userland — policy is controlled through `config/cors.ts`, optional `app.cors(...)` before boot, and per-route or per-group `.cors(...)` / `.withoutCors()`. That keeps preflights and header application in a stable, first-in-pipeline place without every app having to remember to wire CORS manually.

---

## What CORS Does In Voltis

When CORS is enabled for a request, Voltis will:

- detect browser preflight `OPTIONS` requests
- short-circuit those preflights before auth, validation, controllers, or deeper middleware
- add CORS headers to normal matched responses
- add CORS headers to framework-generated responses such as `404`, `405`, [automatic `OPTIONS` `204`](../routing.md#automatic-options-responses), and matched-route `500` responses when the policy allows the origin
- add `Vary: Origin` to those responses (and the preflight `Vary` variants) so a shared cache cannot serve one origin's CORS response to another — see [The Vary header](./vary.md)

If a request does not match an enabled CORS policy, Voltis does not send permissive CORS headers.

---

## Global CORS

Use `config/cors.ts` to define the default CORS policy for the application:

```typescript
// config/cors.ts
import type { CorsConfig } from "voltis/http";

export const corsConfig: CorsConfig = {
    origins: [
        "http://localhost:3000",
        "https://frontend.example.com",
    ],
    methods: "*",
    headers: "*",
    exposedHeaders: ["X-Trace-Id"],
    maxAge: 600,
};
```

This is the normal setup when most of the application should share one policy. Voltis loads `config/cors.ts` during application boot and applies it to the global CORS request processor.

You may still call `app.cors(...)` manually before boot if you need to configure CORS programmatically. A manual `app.cors(...)` call takes precedence over `config/cors.ts`.

Because CORS is framework global middleware registered **before** your own global stack, browser preflights do not reach auth middleware, your other global middleware, or route handlers unless the CORS layer passes them through.

---

## `CorsConfig`

Voltis currently supports these CORS options:

- `origins`
- `methods`
- `headers`
- `exposedHeaders`
- `credentials`
- `maxAge`

Example:

```typescript
export const corsConfig: CorsConfig = {
    origins: ["https://frontend.example.com"],
    methods: ["GET", "POST", "PATCH"],
    headers: ["Content-Type", "Authorization"],
    exposedHeaders: ["X-Request-Id"],
    credentials: true,
    maxAge: 600,
};
```

Important notes:

- `origins` accepts `"*"` or an explicit list of origins
- `methods` accepts `"*"` or an explicit list of HTTP methods
- `headers` accepts `"*"` or an explicit list of request header names
- `credentials: true` cannot be combined with `origins: "*"`
- `credentials: true` cannot be combined with the `"null"` origin either: every sandboxed iframe, `data:` URL and local file sends `Origin: null`, so allowing it would let any such page read responses sent with the visitor's cookies

Either combination fails the boot, in `config/cors.ts` and in a route's or group's `.cors(...)` alike.

---

## Route And Group Overrides

You can override the default policy on a route or route group using `.cors(...)`:

> The examples below use `app.routes()` for brevity. The same `.cors(...)` and `.withoutCors()` APIs work unchanged on routes and groups registered inside a Module's `boot()` hook — see [Routing](../routing.md) for both registration patterns.

```typescript
app.routes((router) => {
    router.group("/api", (group) => {
        group.cors({
            origins: ["https://admin.example.com"],
            methods: ["GET", "POST"],
        });

        group.get("/reports", (context) => {
            return context.response.json({
                reports: [],
            });
        });

        group.get("/public-status", (context) => {
            return context.response.json({
                ok: true,
            });
        }).withoutCors();
    });
});
```

Route precedence is:

- route-specific `.cors(...)`
- inherited group `.cors(...)`
- global `config/cors.ts` or `app.cors(...)`

Use `.withoutCors()` to disable inherited CORS for a specific route.

---

## Route-Only CORS

You can configure CORS directly on a route or group even if you do not want a global default:

```typescript
app.routes((router) => {
    router.get("/webhook-preview", (context) => {
        return context.response.text("Preview");
    }).cors({
        origins: ["http://localhost:5173"],
        methods: ["GET"],
    });
});
```

This is useful when only a small part of the application should be cross-origin.

---

## Preflight Requests

Browsers send a preflight `OPTIONS` request before certain cross-origin requests.

Voltis treats a request as a preflight when it includes:

- `Origin`
- `Access-Control-Request-Method`
- the `OPTIONS` method

Allowed preflights return:

- `Access-Control-Allow-Origin`
- `Access-Control-Allow-Methods`
- `Access-Control-Allow-Headers`
- optional `Access-Control-Allow-Credentials`
- optional `Access-Control-Max-Age`

With [`http.allowMethodSpoofing`](./request.md#a-form-naming-another-method) on, a `POST` whose query string names `PUT`, `PATCH` or `DELETE` in `_method` is handled as that method, and CORS judges it as that method too: against the route it runs and the methods allowed. The same holds for a preflight that announces a `POST` to such a URL. So `methods: ['GET', 'POST']` never shares a `DELETE` route's response with another origin, however the request was sent.

Plain `OPTIONS` routes still work normally when the request is not a browser preflight. And when no explicit `OPTIONS` route exists, a plain `OPTIONS` request to a registered path receives the framework's [automatic `204 No Content` + `Allow` response](../routing.md#automatic-options-responses) — with the simple CORS response headers still applied when the request carries an allowed `Origin`.

---

## Security Guidance

Prefer explicit origin allow-lists in production.

Keep these rules in mind:

- do not combine `credentials: true` with `origins: "*"` or the `"null"` origin
- only expose the headers the frontend actually needs
- prefer explicit origins over permissive development settings once the application is deployed
- use route or group overrides to narrow access instead of widening the global policy

### Wildcard vs explicit methods and headers

Using `"*"` for `methods` and `headers` is convenient during development but can unintentionally allow more than intended in production.

**Development config (permissive):**

```typescript
export const corsConfig: CorsConfig = {
    origins: ["http://localhost:3000"],
    methods: "*",
    headers: "*",
};
```

**Production config (explicit):**

```typescript
export const corsConfig: CorsConfig = {
    origins: ["https://frontend.example.com"],
    methods: ["GET", "POST", "PATCH"],
    headers: ["Content-Type", "Authorization"],
    exposedHeaders: ["X-Request-Id"],
};
```

Using `methods: "*"` on a group that only registers `GET` routes still technically approves `DELETE`, `PUT`, and `PATCH` in preflight responses. Being explicit here closes that gap.

The same applies to `headers: "*"`. If your API only expects `Content-Type` and `Authorization`, listing them explicitly prevents the browser from sending arbitrary custom headers with cross-origin access approved.

### Narrowing access per route group

If different parts of your API need different policies, use group overrides rather than a single wide global policy:

```typescript
export const corsConfig: CorsConfig = {
    origins: ["https://frontend.example.com"],
    methods: ["GET"],
    headers: ["Content-Type"],
};

app.routes((router) => {
    router.group("/admin", (group) => {
        group.cors({
            origins: ["https://admin.example.com"],
            methods: ["GET", "POST", "PATCH", "DELETE"],
            headers: ["Content-Type", "Authorization"],
        });

        group.get("/users", (context) => {
            return context.response.json({ users: [] });
        });
    });
});
```

The admin group receives a tighter, role-specific policy while the global default remains narrow.

---

## CORS and sessions

A front end on the API's own origin, such as a single-page app served by the API itself or behind the same proxy, needs no CORS: its requests are same-origin, and `fetch()` sends the session cookie on them by default.

A front end on another origin, such as `app.example.com` calling `api.example.com`, reads through the [session](../../session/index.md) by sending its requests with credentials. It cannot yet change anything through it: on a route that runs the [CSRF check](../../session/csrf.md), as every route of a new app's web group does, a request that would change something passes only from the application's own origin, and a sibling subdomain is another origin. *Not yet implemented*: sessions for a front end on another origin.

```typescript
// Illustrative — in the front end's own code
await fetch('https://api.example.com/cart', { credentials: 'include' });
```

On the server, turn `credentials` on and name the front end's origin, since credentials cannot be combined with `origins: "*"`:

```typescript
// Illustrative — config/cors.ts
export const corsConfig: CorsConfig = {
    origins: ["https://app.example.com"],
    methods: ["GET", "POST", "PATCH", "DELETE"],
    headers: ["Content-Type"],
    exposedHeaders: ["Retry-After"],
    credentials: true,
    maxAge: 600,
};
```

What the framework does with it:

- **Every response carries the CORS headers,** an error rendered in a handler's place included, and one rendered after the session failed to save. A front end can read why a request failed.
- **`Vary` holds both `Origin` and `Cookie`** on a response that used the session: each is added through the accumulating `vary()`, so neither replaces the other.
- **A preflight starts no session.** The CORS middleware answers it before any group's middleware runs, so it sets no cookie and runs no query.

**A cross-origin script reads only the response headers `exposedHeaders` names,** beyond the few every response shows it (`Cache-Control`, `Content-Language`, `Content-Length`, `Content-Type`, `Expires`, `Last-Modified` and `Pragma`). A route behind the [session lock](../../session/concurrency-and-the-lock.md) answers a wait that runs out with a `503` and `Retry-After`, so a front end that waits before retrying needs `Retry-After` listed, as above. A front end on the API's own origin reads every header as it is.

**The front end must be on the same site as the API to send the cookie at all:** the same host, or a sibling subdomain of the same registrable domain. The session's cookie is `SameSite=Lax` (or `Strict`), which a browser leaves off a request another site starts in the background, so a front end on another site cannot use the session. `SameSite=None` is not offered. A front end on another site would sign in with API tokens, which are [not here yet](../../auth/not-here-yet.md) ([Sessions — Security](../../session/security.md#a-front-end-on-another-origin)).

**`X-CSRF-Token` can never be listed in `exposedHeaders`.** A response carries the session's CSRF token in that header for the application's own pages, so a list that names it, in `config/cors.ts` or on a route, fails the boot ([CSRF protection](../../session/csrf.md#what-else-it-changes)).

### In development

A browser decides whether two addresses are on the same site by their host names, ignoring the port, and compares each host name as it is written. So `localhost` and `127.0.0.1` are different sites, even on one machine: a front end opened at `http://localhost:5173` that calls an API at `http://127.0.0.1:8000` is calling another site, and the browser leaves the session cookie off the request.

Open the front end and call the API by the same host name, and name that host in `origins`:

```typescript
// Illustrative — config/cors.ts in development, for an API called at http://localhost:8000
export const corsConfig: CorsConfig = {
    origins: ["http://localhost:5173"],
    methods: "*",
    headers: "*",
    credentials: true,
};
```

A front-end development server that forwards API requests to the API, through its proxy setting, avoids the question altogether: the browser sees one origin, so no CORS is involved and the cookie is sent as on any same-origin request.

---

## Related

- [Middleware](../middleware.md) — CORS is registered internally as global before-middleware; this is where the stack placement is explained.
- [The Vary header](./vary.md) — CORS sets `Vary: Origin` (and the preflight variants); this explains why, and how it accumulates with other `Vary` contributions instead of overwriting them.
- [Routing — Automatic OPTIONS Responses](../routing.md#automatic-options-responses) — the framework's `204` + `Allow` answer for plain `OPTIONS` requests that are not preflights.
- [Request](./request.md) — the typed query/body/route-param accessors and the full request input surface.
- [Request — A form naming another method](./request.md#a-form-naming-another-method) — the method CORS judges when a form's `POST` is handled as a `PUT`, `PATCH` or `DELETE`.
- [Security response headers](./security-headers.md) — the other per-route header-policy opt-out (`.withoutSecurityHeaders()`, mirroring `.withoutCors()`); the two header sets are disjoint and never interact.
- [Sessions — Security](../../session/security.md#a-front-end-on-another-origin) — the session cookie's `SameSite` and what it means for a front end on another origin.
- [Sessions — Concurrency and the lock](../../session/concurrency-and-the-lock.md) — the `503` with `Retry-After` a front end may need exposed.
