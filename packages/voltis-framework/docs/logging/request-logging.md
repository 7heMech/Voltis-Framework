# Request logging

Voltis ships an opt-in HTTP request logger as a global middleware: `RequestLoggingMiddleware`. New projects scaffolded with `create-voltis` register it automatically; existing apps can add it (or remove it) at any time.

It logs one record per request on the `HTTP` channel, with the method, path, status, duration and the request's id.

The id itself is not this middleware's. The server gives every request one ([The request's id](../core-concepts/http/request.md#the-requests-id)), sends it as the `X-Request-Id` response header, and has every record logged while the request is handled carry it, whether or not this middleware is registered.

---

## Registration

The middleware is exported from `voltis/logging`. Register it on `bootstrap/HttpKernel.ts:globalBeforeMiddleware`:

```typescript
// bootstrap/HttpKernel.ts
import type { MiddlewareReference } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [
        RequestLoggingMiddleware,
    ];
}
```

See [Kernels](../system/kernels.md) for the wider story behind userland kernel definitions.

Order matters slightly — `RequestLoggingMiddleware` should be **before** anything that might short-circuit a response, so that response is logged too, and the framework's CORS middleware (which is registered automatically before any global middleware) already runs first so request logs are emitted regardless of CORS verdict.

---

## What gets logged

A successful request:

```
2026-05-01T08:36:04.182Z [Voltis] [HTTP]         INFO   GET /users -> 200 (12ms)
  context={ method="GET", path="/users", status=200, durationMs=12, requestId="01H4PJK7..." }
```

The `method` is the one the request was handled as. When [`http.allowMethodSpoofing`](../core-concepts/http/request.md#a-form-naming-another-method) is on and a form's `POST` named another method, the record also carries the method that was sent, as `sentMethod`, so it can be matched to a proxy's own log of the request:

```
2026-05-01T08:36:04.240Z [Voltis] [HTTP]         INFO   PUT /articles/7 -> 200 (9ms)
  context={ method="PUT", path="/articles/7", status=200, durationMs=9, requestId="01H4PJK8...", sentMethod="POST" }
```

A signed-in request's records, the request log's own included, also carry the id of the user it acted as, in `extra.userId`, and, while that user was signed in as another user, the id of the user behind them, in `extra.impersonatorId`. They are added by the `userId` processor, which is on by default ([Processors — `UserIdProcessor`](./processors.md#useridprocessor)).

A 4xx (validation, auth, not-found) is logged as `WARN`:

```
2026-05-01T08:36:04.331Z [Voltis] [HTTP]         WARN   POST /api/orders -> 422 (8ms)
```

A 5xx is logged as `ERROR`:

```
2026-05-01T08:36:04.501Z [Voltis] [HTTP]         ERROR  GET /reports -> 500 (1247ms)
```

### A request whose handler throws

A request that throws is logged like any other, with the status its exception became: a thrown `NotFoundException` is a `WARN` record at `404`, a failed validation a `WARN` at `422`, and an unexpected error an `ERROR` at `500`.

```
2026-05-01T08:36:04.612Z [Voltis] [HTTP]         WARN   GET /posts/7 -> 404 (3ms)
```

The middleware writes its record once the response is finalised ([`context.onResponseFinalised()`](../core-concepts/http/context.md#when-the-response-is-finalised)), which is what lets it name that status: an exception passes through every middleware before it is turned into a response. The record does not carry the exception. The [exception handler](../core-concepts/exception-handling.md) reports that, once, as its own record with the stack trace, and both records carry the request's id.

### A client that disconnected

A request whose client went away before a response could be sent is written at `INFO`, with no status, since no response reached anyone:

```
2026-05-01T08:36:05.020Z [Voltis] [HTTP]         INFO   GET /reports -> client disconnected (1247ms)
  context={ method="GET", path="/reports", durationMs=1247, requestId="01H4PJK9...", clientDisconnected=true }
```

A request the shutdown drain ended is not one of these: its client is still waiting, and is sent a `503`, which the record names.

---

## Status → level mapping

| Status range | Level     |
|--------------|-----------|
| `< 400`      | `info`    |
| `400`–`499`  | `warn`    |
| `500`+       | `error`   |

The status is the one the client is sent, so the mapping holds for a request that threw as well. A client that disconnected is the one record outside it, at `info`.

This is hard-coded in v1 — if you need different mappings, extend `RequestLoggingMiddleware` and override `logFinishedRequest` (and `logAbandonedRequest` for a client that disconnected).

The duration runs from the middleware's turn to the response's finalisation. For a streamed response that is the time to its headers, not the stream's lifetime.

---

## The request id

Every record carries the request's id as `requestId`. It is the same id the response carries in its `X-Request-Id` header and the same one every other record logged for the request carries, so a client that prints the header on failure (for example `curl -i`), or a visitor who quotes the id from an error page, leads you to the request's records.

The id is the server's own: a random UUID made for each request. An `X-Request-Id` header a client or a proxy sends is not read. With [`http.requestId.enabled`](../core-concepts/http/request.md#request-id-settings) off, a request has no id and its record carries no `requestId`.

---

## Path exclusions

Some paths produce far more noise than signal: health checks, metrics endpoints, ping probes, and the files of `public/`. Leave them out with `requests.exclude` in `config/logging.ts`:

```typescript
requests: { enabled: true, exclude: ['/health', '/ping', '/build/*', '/img/*'] }
```

An entry takes one of two forms:

- **A whole path**, such as `'/health'`. It leaves out a request whose path is exactly `/health`, and not `/health/live` or `/health/42`.
- **A folder followed by `/*`**, such as `'/build/*'`. It leaves out every request whose path starts with `/build/`, however deep: `/build/app-4f2a.js` and `/build/fonts/inter.woff2`. It does not match `/build` itself, or `/builder`. This is the form for files whose names change, such as a front-end build's hashed files.

The entry is compared with `request.path`, which has no query string.

Nothing else is a pattern. An entry that does not start with `/`, or that holds a `*` anywhere but as that final `/*` (`'*.css'`, `'/build*'`, `'/a/*/b'`), fails the boot with a `LoggerError` naming the entry, so a pattern the list cannot express is never an entry that quietly matches nothing. For a rule the list cannot express, [override `shouldSkipPath()`](#removing-or-replacing-the-middleware).

The `config/logging.ts` a new app ships with lists `'/build/*'`, the front-end build's folder: each browser fetches those files once and keeps them, so their records say little.

A request that is left out gets no record in the request log, whatever its status: a `404` or a `500` under an excluded folder is not there. With `'/build/*'` listed, that includes the `404` for a build file an old page still names after a new build replaced it; remove the entry to log those. It keeps its id: its response still has the `X-Request-Id` header, the records logged while it runs still carry `requestId`, and an exception it throws is still logged by the exception handler.

---

## Logging the client IP

By default the IP address is not included in request log records. Enable it with `includeIp`:

```typescript
requests: { enabled: true, includeIp: true }
```

When enabled, the record gains an `ip` field with the resolved client IP:

```
2026-05-01T08:36:04.182Z [Voltis] [HTTP]  INFO   GET /users -> 200 (12ms)
  context={ method="GET", path="/users", status=200, durationMs=12, requestId="...", ip="203.0.113.42" }
```

`ip` is `null` (and omitted from the record) when the client IP is unavailable — for example in tests that construct a request without a real TCP connection.

**Proxy / load-balancer note:** the logged `ip` is `request.clientIp()`, so it is **proxy-aware**. With no trusted proxies configured it is the raw socket address as seen by the server; behind a reverse proxy or load balancer you have trusted, it is the originating client extracted from `X-Forwarded-For`. See [Trusted proxies and forwarded headers](../core-concepts/http/trusted-proxies.md) to configure trust. (To log the immediate socket peer regardless of proxies, read `request.rawIp` in a custom subclass.)

---

## Async-context propagation

The HTTP kernel handles each request inside the logger's request frame, which means every `log().channel('...').info(...)` call made **for the request** automatically carries its id, at any depth: in middleware, in the handler, in an exception handler, and in the producer of a streamed response:

```typescript
// Illustrative — the Orders module's OrderController, with PlaceOrderHandler injected as placeOrder
public async store(context: Context): Promise<HttpResponse>
{
    log().channel('Orders').info('Placing order');                  // requestId attached automatically
    const input = await context.request.validate(PlaceOrderRequest);

    // Any logs inside the handler carry it too.
    const orderId = await this.placeOrder.handle(new PlaceOrderAction(input.customerId, input.lines));
    log().channel('Orders').info('Order placed', { orderId: orderId });

    return context.response.json({ data: { id: orderId } }, HttpStatus.CREATED);
}
```

This works because `AsyncLocalStorage` propagates through every form of async work in Node/Bun (Promises, microtasks, timers, immediate callbacks, …). You never have to thread the id manually.

---

## Request-id outside HTTP

The same `RequestIdProcessor` is reusable from any code that wants to stamp a batch of logs with a correlation id — cron tasks, scripts, a warm-up.

Queue jobs need none of this. The framework runs every attempt at a job, on either queue driver, and its `failed()` hook, with the job's id as the request id, so every line a job logs carries it ([Workers](../queue/workers.md)).

For other work, call `log().runWithRequestId(id, fn)` directly. The method is available on the `Logger` instance returned by `log()`, so there is nothing extra to import:

```typescript
// Illustrative — assumes importCatalogue, a function of your own
import { log } from 'voltis/logging';

await log().runWithRequestId('import-' + crypto.randomUUID(), async () => {
    log().channel('Catalogue').info('Importing the catalogue');
    await importCatalogue();
    log().channel('Catalogue').info('Catalogue imported');
});
```

If the `requestId` processor is disabled in `config/logging.ts`, the callback still runs and no id is attached to its records — the call is always safe to make.

---

## Removing or replacing the middleware

`RequestLoggingMiddleware` is a normal middleware class. Drop it from `HttpKernel.globalBeforeMiddleware` and the request log goes away entirely.

To customise the behaviour — different log fields, different level rules — extend the class and override the methods you want to change:

```typescript
// shared/Interface/Middleware/CustomRequestLoggingMiddleware.ts
import { RequestLoggingMiddleware } from 'voltis/logging';
import type { Context } from 'voltis/http';

export class CustomRequestLoggingMiddleware extends RequestLoggingMiddleware
{
    protected override shouldSkipPath(requestPath: string): boolean
    {
        // Add your own skip logic on top of the configured exclude list.
        return super.shouldSkipPath(requestPath) || requestPath.endsWith('.map');
    }
}
```

Then swap the registration on `bootstrap/HttpKernel.ts`:

```typescript
// bootstrap/HttpKernel.ts
import type { MiddlewareReference } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { CustomRequestLoggingMiddleware } from '@shared/Interface/Middleware/CustomRequestLoggingMiddleware';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [
        CustomRequestLoggingMiddleware,
    ];
}
```

If the change you need cannot be achieved through extension, remove the middleware entirely and register your own class that extends `Middleware` directly. Have it write its record from a listener registered with [`context.onResponseFinalised()`](../core-concepts/http/context.md#when-the-response-is-finalised), as the built-in one does: code after `await next()` never sees the response of a request that threw.

---

## Related

- [Logging](./index.md) — the `requests` block of `config/logging.ts`, channels and levels, and how a record reaches its transports.
- [Request — The request's id](../core-concepts/http/request.md#the-requests-id) — `request.id`, the `X-Request-Id` header, and the `http.requestId` settings that decide where the id is shown.
- [Context — When the response is finalised](../core-concepts/http/context.md#when-the-response-is-finalised) — `context.onResponseFinalised()`, which the middleware writes its record from, and a replacement logger can use too.
- [Processors — `RequestIdProcessor`](./processors.md#requestidprocessor) — the processor that adds the request id to every record made inside the frame, and the `processors.requestId` setting that turns it off.
- [Kernels](../system/kernels.md#httpkernel) — the userland `HttpKernel` and its `globalBeforeMiddleware`, where the middleware is registered.
- [Middleware](../core-concepts/middleware.md) — writing the `Middleware` subclass a replacement logger extends.
- [Trusted proxies and forwarded headers](../core-concepts/http/trusted-proxies.md) — what `request.clientIp()` returns behind a proxy, and so what `includeIp` logs.
- [Request — A form naming another method](../core-concepts/http/request.md#a-form-naming-another-method) — when `method` and `sentMethod` differ in a record.
- [Workers](../queue/workers.md) — the job's id that every line a queue job logs carries as its request id.
