# Request Lifecycle — Architecture

This page traces a single HTTP request from the moment Bun hands it to Voltis
through to the response written back on the wire. It is the runtime counterpart
to [Application boot](../system/application-boot.md): boot assembles the
framework once; the request lifecycle is what runs on every request afterwards.

## The one-paragraph summary

Every request is handled by the **runtime `HttpKernel`** (one per server, built
at boot). The kernel wraps each request in a fresh per-request dependency scope,
runs a fixed sequence of gates (forwarded-header firewall → public files →
routing → CORS → body-size limit), then drives the request through the
**middleware onion** to the route handler, and finally serialises the response. Anything thrown along
the way unwinds into a three-layer exception pipeline. The per-request scope
always settles, success or failure — as the kernel returns for buffered
responses, or when the stream ends for streamed ones.

## Where a request enters

The HTTP server (`HttpServer`, built on `Bun.serve`) owns the socket. For each
request it reads the peer address, builds a `Context`, and calls the kernel:

```ts
// Illustrative — this wiring lives inside the framework's HttpServer (options abridged).
const context = Context.create(bunRequest, {
    remoteIp: server.requestIP(bunRequest)?.address ?? null,
    scheme: boundScheme,                 // http | https, fixed at bind time
    trustedProxyResolver: resolver,      // interprets X-Forwarded-* / Forwarded
    inputExpander: inputExpander,        // bracket-notation key expansion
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
   The request runs inside the logger's request frame too, error handling
   and finalisation included, so every record logged for it carries its
   [id](../core-concepts/http/request.md#the-requests-id), and, once the
   signed-in user is loaded, the user's id
   ([Processors](../logging/processors.md#useridprocessor)).
2. **Forwarded-header firewall.** When a trusted-proxy policy requires eager
   validation, conflicting `Forwarded` + `X-Forwarded-*` headers raise
   `ConflictingForwardedHeadersException` (400) and an untrusted `Host` raises
   `UntrustedHostException` (400). Otherwise this is a no-op and forwarded
   resolution stays lazy. See [Trusted proxies](../core-concepts/http/trusted-proxies.md).
3. **Public files.** A `GET` or `HEAD` whose path is a file of the
   application's `public/` folder is answered with that file, ahead of
   routing, so a file wins over a route of the same path. The global
   middleware stack still runs around it, with the file as its last step,
   and the response is finalised as below, so CORS, the security headers and
   the request log apply. Nothing a route declares applies: no group or
   route middleware, so no session and no cookie from the framework, no
   body-size step and no input transforms. Every other request goes on to
   the steps below.
4. **Route resolution.** The router matches method + path to a route, or
   reports not-found / method-not-allowed / a trailing-slash redirect.
5. **CORS preparation.** When CORS is configured, request state is prepared so
   the response carries the right `Access-Control-*` headers (including on the
   error paths below). See [CORS](../core-concepts/http/cors.md).
6. **Body-size limit.** For a matched route, the `Content-Length` is pre-checked
   and a lazy cap is armed against the streamed body; an over-limit request
   raises `PayloadTooLargeException` (413). This is the framework guard that
   sits *behind* Bun's own transport ceiling — see
   [Request size limits](../core-concepts/http/request-size-limits.md).
7. **Build the global middleware stack**, honouring any per-route exclusions
   (`.withoutMiddleware(...)`).
8. **Run the middleware onion** (see below). At the centre of the onion, for a
   matched route:
   - **Produces gate** — if the route declares the media types it can produce
     (`.produces(...)`) and the client accepts none of them, raise
     `NotAcceptableException` (406) and stamp `Vary: Accept`.
   - **Invoke the handler** — a controller action (resolved and called through
     the container, with the per-request scope) or a plain closure handler.
   - For a **non-matched** route, apply the resolver's outcome instead: a
     redirect, a 404, a 405 (with an accurate `Allow` header), or the automatic
     `204` courtesy answer to a bare `OPTIONS`. A `GET` or `HEAD` that asks for
     an HTML page and matched no route's path is answered by the
     [fallback route](../core-concepts/routing.md#the-fallback-route), when the
     application has one, as a matched route is, with `Vary: Accept` added.
9. **Finalise the response.** On every path, an error render included:
   - the request's session, if its route started one, is saved, its cookie
     queued and its events dispatched, and the session's CSRF token, when it
     has one and the request did not come from another site, is written in
     the `X-CSRF-Token` header — see
     [Sessions — Storage and saving](../session/storage-and-saving.md#one-save-per-request)
     and [CSRF protection](../session/csrf.md#how-a-page-gets-the-token);
   - the queued cookies are encrypted or signed and written as `Set-Cookie`
     headers;
   - the `Date` header is stamped from `Clock.now()` (unless the handler
     already set one);
   - the `X-Request-Id` header is stamped with the request's id, unless the
     application set one or `http.requestId.responseHeader` is off;
   - the cache headers are settled: a response with no `Cache-Control` gets
     `private, no-cache`, and one built for one visitor (it sets a cookie,
     used the session, carries its CSRF token, loaded the signed-in user, or
     was marked with `forbidSharedCaching()`) is made unstorable by shared
     caches — see
     [Caching](../core-concepts/http/caching.md#a-response-for-one-visitor-is-never-shared);
   - the [security headers](../core-concepts/http/security-headers.md) are
     stamped, the content security policy with the request's nonce in place of
     `{csp-nonce}`, and in development widened for a running Vite development
     server;
   - the listeners registered with
     [`context.onResponseFinalised()`](../core-concepts/http/context.md#when-the-response-is-finalised)
     are called, in order, with the response the client is sent and how the
     request ended; the [request log](../logging/request-logging.md) is
     written from one;
   - a `HEAD` request returns the status and headers with the body stripped;
     otherwise the response is converted to a Bun `Response`.
10. **On a throw — the exception pipeline** (next section). The error response
    it renders is finalised by the same step above.
11. **Always — settle the per-request scope.** A `finally` ends the scope on
    every path, including errors. Buffered responses dispose the request-scoped
    instance store immediately; a response leaving with a pending
    [streamed body](../core-concepts/http/streaming.md) hands disposal to the
    stream's settlement instead, so its producer keeps a live scope until the
    stream closes, errors, or the client disconnects.

### Where events run

An event a handler dispatches, and what a commit releases or declares, is delivered while the handler runs, at the centre of the onion, in the request's own scope, so a response waits for its listeners ([Events — Where deliveries run](../events/where-deliveries-run.md)). The one exception is the session's own events, which are framework events: they are dispatched as the response is finalised, once the session's save has stood, and before the response is sent ([Session events](../session/events.md)).

## The middleware onion

Middleware wraps the handler like layers of an onion. Each middleware receives
the `Context` and a `next` callback; calling `next()` descends to the next layer
(ultimately the route handler), and the value flowing back out is the response:

```ts
// Illustrative — a middleware that decorates the response on the way out.
import type { Context, MiddlewareContract, MiddlewareNext } from "voltis/http";
import type { HttpResponse } from "voltis/http";

export class ResponseTimeMiddleware implements MiddlewareContract
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // "before" phase — runs on the way in.
        const startedAt = performance.now();
        const response = await next();

        // "after" phase — runs on the way back out, on the final response.
        response.setHeader("X-Response-Time", `${ Math.round(performance.now() - startedAt) }ms`);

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
listener exactly once, handing it how the request ended — the mechanism behind
the database module's leaked-transaction net, which rolls back any manual
transaction handle still open when its request ends, and behind the unit of
work's request-end report (see [How a scope ends](#how-a-scope-ends--scopeoutcome)).
Code that disposes a store it created itself passes the outcome:
`store.dispose({ outcome: "completed" })`. The first disposal decides, and a
later call does nothing, even one made from inside a listener.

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
completion or failure, an explicit close, a client disconnect, or the shutdown
drain.
Disposal is what ends the scope's validity either way: work that outlives the
settled request (a fire-and-forget continuation, a detached timer) still sees
the frame, but a request-scoped read there fails loud with
`RequestScopeEndedError` — never silently longer. Nothing awaits that work, so
its failure reaches no exception handler: the framework logs it as an
unhandled rejection, or, thrown straight from a timer's callback, as an
uncaught exception, which ends the process (see
[Uncaught failures](../system/uncaught-failures.md)). A row or an entity the ORM
handed out in that request gives up none of its values there: reading or
writing one is refused with
[`RequestOwnedObjectError`](../database/errors.md#requestownedobjecterror)
(see [ORM — Where state lives](../database/orm/where-state-lives.md)). The four resolution paths and
how request scope fits them are covered in
[Dependency injection](./dependency-injection.md).

## How a scope ends — `ScopeOutcome`

Every disposal listener receives a `ScopeOutcome`, a type exported from
`voltis/container`, saying how its scope ended:

```ts
// Illustrative — the shape a disposal listener receives.
type ScopeOutcome =
    | { readonly outcome: "completed" }
    | { readonly outcome: "failed"; readonly reason: "threw" | "producer-failed" | "disconnected" | "shutdown" | "timed-out" | "session-ended" };
```

A failure carries why the scope failed, never the error itself: the exception
pipeline reports the error, once. The reasons' union is not exported by name,
so a listener narrows on `outcome` first. Per-scope teardown uses it to tell
work that finished from work that was abandoned: the unit of work's
request-end report warns about staged writes never committed only for a scope
that `completed`, since a failed one abandoned its writes on purpose (see
[ORM — The unit of work](../database/orm/unit-of-work.md)).

How each channel records it:

- **An HTTP request** ends `completed` unless a failure is recorded, and the
  first failure recorded wins, so the earliest cause is the one a listener
  sees. A throw leaving the route handler — a controller action or a plain
  closure — is recorded `threw` before it unwinds through the middleware, so a
  middleware that catches it around `next()` and answers with a response of its
  own still leaves the request failed. A throw a controller's own exception
  handler renders is `threw`, as is any other throw that reaches the kernel, an
  HTTP exception included. An unmatched route's 404, which throws nothing, and
  a handler that returns a 500 response of its own are no failure.
- **An aborted request** records the abort's reason instead of `threw`:
  `disconnected` when the client went away, `shutdown` when the
  [shutdown drain](../system/shutdown.md) cut it off — whether the request was
  already aborted at dispatch or its handler met the abort as a throw.
- **A streamed response** ends its request with the stream: `completed` when
  the producer completes or calls `stream.close()`, `producer-failed` when
  the producer fails after the headers were sent (the abort's reason instead,
  if the request's signal had already fired), `disconnected` on a client
  cancellation or a failed heartbeat, `shutdown` on the shutdown drain, and
  `session-ended` when the stream of a signed-in user was ended because their
  session ended or stopped being theirs. A
  streamed body the response discarded — a `HEAD` answer, a 304, a replaced
  body — adds no failure of its own, and a failure recorded before the stream
  settled still wins.
- **A console command** ends `failed` with `threw` when it threw — whether its
  own exception handler rendered the throw or the console chain did — and
  `completed` otherwise, whatever exit code it returned.
- **An attempt at a job** ends `completed` when `handle()` returns, `failed` with
  `threw` when it throws, `timed-out` when it passes its timeout, and `shutdown`
  when a worker's drain interrupts it. The store is disposed as soon as the
  attempt ends, so a job's code still running after a timeout meets the ended
  scope ([Where jobs run](../queue/where-jobs-run.md)).
- **Out-of-band work** run through `container.runInScope(work)` ends
  `completed` when `work` returns and `failed` with `threw` when it throws; the
  recipe is on [Facades & Helpers](../core-concepts/facades-and-helpers.md#out-of-band-work-containerruninscope).

One throw goes unrecorded: a middleware's own throw — not the handler's — that
an outer middleware catches around `next()` and answers with its own response
leaves the request `completed`. Recording it is *Not yet implemented*.

---

## Related

- [Application boot](../system/application-boot.md) — how the kernel, router, middleware and modules are assembled before any request arrives.
- [Kernels — exception handler resolution](../system/kernels.md#exception-handler-resolution) — the runtime vs definition distinction and the per-layer exception dispatch in full.
- [Middleware](../core-concepts/middleware.md) — writing middleware, the `next()` contract, and short-circuiting.
- [Content negotiation](../core-concepts/http/content-negotiation.md) — the `Accept` handling behind the produces gate and `respondTo`.
- [Request size limits](../core-concepts/http/request-size-limits.md) — the `http.maxBodySize` cap and per-route overrides behind the transport ceiling.
- [Dependency injection](./dependency-injection.md) — the per-request scope and the four resolution paths.
- [Facades & Helpers — request-scoped facades](../core-concepts/facades-and-helpers.md#request-scoped-facades) — the userland surface built on the request-scope frame this page describes.
- [ORM — The unit of work](../database/orm/unit-of-work.md) — the request-end report, which reads the scope's outcome.
- [ORM — Where state lives](../database/orm/where-state-lives.md) — what the ORM keeps per scope, and `container.runInScope()` for work outside a request.
- [Events](../events/index.md) — what a request's listeners do, and when they run.
- [Sessions — Storage and saving](../session/storage-and-saving.md) — the session's one save per request, made as the response is finalised.
- [Where jobs run](../queue/where-jobs-run.md) — the request scope each attempt at a job opens, on a worker or inside its caller under `sync`.
- [Uncaught failures](../system/uncaught-failures.md) — the failures that escape the request pipeline, from work a request did not await.
