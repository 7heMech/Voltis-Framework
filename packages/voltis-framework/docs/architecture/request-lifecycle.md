# Request Lifecycle — Architecture

This page traces a single HTTP request from the moment Bun hands it to Voltis
through to the response written back on the wire. It is the runtime counterpart
to [Application boot](../system/application-boot.md): boot assembles the
framework once; the request lifecycle is what runs on every request afterwards.

## The one-paragraph summary

Every request is handled by the **runtime `HttpKernel`** (one per server, built
at boot). The kernel wraps each request in a fresh per-request dependency scope,
runs a fixed sequence of gates (forwarded-header firewall → routing → CORS →
body-size limit), then drives the request through the **middleware onion** to
the route handler, and finally serialises the response. Anything thrown along
the way unwinds into a three-layer exception pipeline. The per-request scope
always settles, success or failure — as the kernel returns for buffered
responses, or when the stream ends for streamed ones.

## Where a request enters

The HTTP server (`HttpServer`, built on `Bun.serve`) owns the socket. For each
request it reads the peer address, builds a `Context`, and calls the kernel:

```ts
// Illustrative — this wiring lives inside the framework's HttpServer.
const context = Context.create(bunRequest, {
    remoteIp: server.requestIP(bunRequest)?.address ?? null,
    scheme: boundScheme,                 // http | https, fixed at bind time
    trustedProxyResolver: resolver,      // interprets X-Forwarded-* / Forwarded
});

return await httpKernel.handle(context);
```

The `Context` pairs the `HttpRequest` and `HttpResponse` for this request and
carries the per-request [state map](../core-concepts/http/context.md). One
`Context` is created per request and discarded once the response is sent.

## The pipeline, in order

`HttpKernel.handle(context)` runs these steps in this exact order:

1. **Open a per-request scope.** A fresh request-scoped instance store is
   created. Request-scoped services resolve into this store and nothing leaks
   between requests — see [Dependency injection](./dependency-injection.md).
2. **Forwarded-header firewall.** When a trusted-proxy policy requires eager
   validation, conflicting `Forwarded` + `X-Forwarded-*` headers raise
   `ConflictingForwardedHeadersException` (400) and an untrusted `Host` raises
   `UntrustedHostException` (400). Otherwise this is a no-op and forwarded
   resolution stays lazy. See [Trusted proxies](../core-concepts/http/trusted-proxies.md).
3. **Route resolution.** The router matches method + path to a route, or
   reports not-found / method-not-allowed / a trailing-slash redirect.
4. **CORS preparation.** When CORS is configured, request state is prepared so
   the response carries the right `Access-Control-*` headers (including on the
   error paths below). See [CORS](../core-concepts/http/cors.md).
5. **Body-size limit.** For a matched route, the `Content-Length` is pre-checked
   and a lazy cap is armed against the streamed body; an over-limit request
   raises `PayloadTooLargeException` (413). This is the framework guard that
   sits *behind* Bun's own transport ceiling — see
   [Request size limits](../core-concepts/http/request-size-limits.md).
6. **Build the global middleware stack**, honouring any per-route exclusions
   (`.withoutMiddleware(...)`).
7. **Run the middleware onion** (see below). At the centre of the onion, for a
   matched route:
   - **Produces gate** — if the route declares the media types it can produce
     (`.produces(...)`) and the client accepts none of them, raise
     `NotAcceptableException` (406) and stamp `Vary: Accept`.
   - **Invoke the handler** — a controller action (resolved and called through
     the container, with the per-request scope) or a plain closure handler.
   - For a **non-matched** route, apply the resolver's outcome instead: a
     redirect, a 404, a 405 (with an accurate `Allow` header), or the automatic
     `204` courtesy answer to a bare `OPTIONS`.
8. **Finalise the response.** The `Date` header is stamped from `Clock.now()`
   (unless the handler already set one); a `HEAD` request returns the status and
   headers with the body stripped; otherwise the response is converted to a Bun
   `Response`.
9. **On a throw — the exception pipeline** (next section).
10. **Always — settle the per-request scope.** A `finally` ends the scope on
    every path, including errors. Buffered responses dispose the request-scoped
    instance store immediately; a response leaving with a pending
    [streamed body](../core-concepts/http/streaming.md) hands disposal to the
    stream's settlement instead, so its producer keeps a live scope until the
    stream closes, errors, or the client disconnects.

## The middleware onion

Middleware wraps the handler like layers of an onion. Each middleware receives
the `Context` and a `next` callback; calling `next()` descends to the next layer
(ultimately the route handler), and the value flowing back out is the response:

```ts
// Illustrative — a middleware that decorates the response on the way out.
import type { Context, MiddlewareContract, MiddlewareNext } from "voltis/http";
import type { HttpResponse } from "voltis/http";

export class RequestIdMiddleware implements MiddlewareContract
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // "before" phase — runs on the way in.
        const response = await next();

        // "after" phase — runs on the way back out, on the final response.
        response.setHeader("X-Request-Id", crypto.randomUUID());

        return response;
    }
}
```

> Security headers like `X-Frame-Options` need no middleware of your own — the framework stamps a [secure default set](../core-concepts/http/security-headers.md) on every response at finalisation, and a handler- or middleware-written header always wins over it.

Two shapes are idiomatic: **short-circuit** (return `context.response` without
calling `next()` — e.g. an auth guard returning 401) and **continue-and-decorate**
(`await next()`, then mutate the returned response). Every middleware must return
the single `context.response` instance; the runtime rejects anything else, which
is what guarantees response-decorating middleware always lands on the final
response. Global middleware is declared on the userland kernel as
`globalBeforeMiddleware` / `globalAfterMiddleware` — see [Kernels](../system/kernels.md)
and [Middleware](../core-concepts/middleware.md).

## Exception handling — three layers

A throw anywhere in the pipeline unwinds to the kernel's `catch`. The response
is first reset (so a half-built response can't leak), then dispatch walks three
layers in order:

1. **Per-controller handler** — a controller's own `ControllerExceptionHandler`,
   which already ran inside the controller invoker before the throw reached the
   kernel.
2. **Global handlers** — the mappings declared on `HttpKernel.exceptionHandlers`.
   Dispatch walks the thrown exception's prototype chain and the **closest
   registered ancestor wins**.
3. **Framework default** — `DefaultExceptionHandler`, the safety floor that
   always renders *something* when no userland layer claimed the error.

Reporting obeys a **single-log-entry** rule: an error is reported once, even as
it passes through the layers. If a userland handler itself throws inside
`report()` or `render()`, the kernel logs that crash at ERROR on the `HTTP`
channel and falls back to a plain `500`. CORS headers are re-applied to error
responses so a failed request is still answered correctly cross-origin. See
[Exception handling](../core-concepts/exception-handling.md) and
[Kernels — exception handler resolution](../system/kernels.md#exception-handler-resolution).

## Per-request scope

The request-scoped instance store opened in step 1 is the lifetime boundary for
request-scoped services: each request gets its own instances, and they are
disposed when the request settles. This is why request-scoped state never bleeds
between concurrent requests, and why the settle in step 10 runs on every path.
Disposal is also the framework's per-request **teardown seam**: a service can
register a disposal listener on its store, and the kernel's settle runs every
listener exactly once — the mechanism behind the database module's
leaked-transaction net, which rolls back any manual transaction handle still
open when its request ends.

The kernel also publishes the store **ambiently** for the whole dispatch: it
wraps every request in a request-scope frame (`AsyncLocalStorage`) carrying the
store and the request's `Context`, so middleware, plain route closures, and
every exception-handling layer observe the same scope without it being threaded
by parameter — the mechanism behind
[request-scoped facades](../core-concepts/facades-and-helpers.md#request-scoped-facades).

**The scope lives exactly as long as the request.** For a buffered response
that is until the handler returns — the kernel disposes the store as it hands
the response back. For a [streamed response](../core-concepts/http/streaming.md)
the request is not over when the handler returns: the producer runs inside the
request's own frame (captured when the stream was armed and re-entered around
its start), and the store stays live until the stream settles — producer
completion, an explicit close, a client disconnect, or the shutdown drain.
Disposal is what ends the scope's validity either way: work that outlives the
settled request (a fire-and-forget continuation, a detached timer) still sees
the frame, but a request-scoped read there fails loud with
`RequestScopeEndedError` — never silently longer. The four resolution paths and
how request scope fits them are covered in
[Dependency injection](./dependency-injection.md).

---

## Related

- [Application boot](../system/application-boot.md) — how the kernel, router, middleware and modules are assembled before any request arrives.
- [Kernels — exception handler resolution](../system/kernels.md#exception-handler-resolution) — the runtime vs definition distinction and the per-layer exception dispatch in full.
- [Middleware](../core-concepts/middleware.md) — writing middleware, the `next()` contract, and short-circuiting.
- [Content negotiation](../core-concepts/http/content-negotiation.md) — the `Accept` handling behind the produces gate and `respondTo`.
- [Request size limits](../core-concepts/http/request-size-limits.md) — the `http.maxBodySize` cap and per-route overrides behind the transport ceiling.
- [Dependency injection](./dependency-injection.md) — the per-request scope and the four resolution paths.
- [Facades & Helpers — request-scoped facades](../core-concepts/facades-and-helpers.md#request-scoped-facades) — the userland surface built on the request-scope frame this page describes.
