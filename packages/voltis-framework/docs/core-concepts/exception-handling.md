# Exception Handling

Voltis has a three-layer exception handling model:

1. **Per-controller handler** — first chance, scoped to a single controller (and its subclasses).
2. **Global handlers** — declared on `bootstrap/HttpKernel.ts`, scoped to the whole app, dispatched by walking the thrown exception's prototype chain so the closest registered ancestor wins (registration order is irrelevant).
3. **Framework default handler** — the unconditional safety floor that runs whenever the userland layers do not produce a response.

For most applications you do not need to implement any of these — the framework default produces sensible responses for all exception types out of the box, negotiating the format per client (JSON for API callers, an HTML page for browsers — see [Negotiated rendering](#negotiated-rendering-json-vs-html)). Userland handlers are for situations where a module or the whole app needs to shape its error responses differently from the defaults, or attach additional logging.

| Layer | Lives on | Best for |
|---|---|---|
| Per-controller | A specific controller class | Domain-specific error shapes for one controller (and its subclasses) |
| Global | `bootstrap/HttpKernel.ts` `exceptionHandlers` field | App-wide error shapes (e.g. consistent `ValidationException` shape across every controller) |
| Framework default | Built into the kernel | Always-on safety floor — never replaced |

This page teaches the HTTP channel. The console and job channels have the same layers, each with a render contract of its own: a console handler returns an exit code ([Console — Exception handling](../console/exception-handling.md)), and a job handler returns a `JobOutcome` that retries, fails or drops the job, declared on `bootstrap/JobKernel.ts` or on a job class ([Failures and retries](../queue/failures-and-retries.md)).

> **Looking for app-wide audit logs / Sentry / monitoring?** Jump straight to [Catch-all handlers — when and how](#catch-all-handlers--when-and-how) for the recommended shape and safety considerations.

---

## The exception flow

When an exception escapes a controller action (or any code called from it):

1. **Per-controller handler** — if the controller declares one, the framework calls **both** `handler.report(error, context)` (writing a log entry) and `handler.render(error, context)` (shaping the response). Render and report are independent: report **always runs** when the handler matches, regardless of whether render produces a response. If render returns an `HttpResponse`, that response is used and the flow stops; if it returns `null`, the exception bubbles to the next layer with the already-reported flag set.
2. **Global handlers** — the framework walks the thrown exception's prototype chain looking for the closest registered ancestor across all mappings. Specific classes automatically beat their base classes; registration order does not matter. The matched handler is resolved through DI; both `report()` (subject to the single-log rule) and `render()` run, in that order. If `render()` returns a response it is used; if it returns `null` the flow falls through to the framework default for rendering.
3. **Framework default handler** (`DefaultExceptionHandler`) — catches everything no userland handler claimed. Renders the error response, negotiated as JSON or an HTML page ([Negotiated rendering](#negotiated-rendering-json-vs-html)), logs 5xx errors to the HTTP channel (skipped if already reported by an upstream layer), and sets any required headers (`Retry-After`, `Allow`). It also gives channel-agnostic errors from other modules their HTTP status: `ValidationException` 422 (or, for a form a browser submitted, [a redirect back to the form](#a-failed-form-validation-is-redirected-back)), a malformed date header's `InvalidHttpDateError` 400, and the database module's `RecordNotFoundError` 404 and `StaleEntityError` 409, each with a generic body ([Database errors — 404 and 409](#database-errors--404-and-409)). Any other error that is not an `HttpException` is answered with a generic 500.
4. **Safety net** — if a handler itself throws (a bug in your handler code) or returns a misshapen response, the framework handles it gracefully without hanging the request. The behaviour depends on which layer crashed:
   - A **per-controller handler crash** is logged at ERROR on the `HTTP` channel and the **original exception escalates** to the global handlers and the framework default. The request still gets the response the original exception would have produced — a buggy controller-scoped handler does not break the request lifecycle.
   - A **global handler crash** falls back to a generic `500 Internal Server Error`, negotiated like every other error response, with the crash logged at ERROR. The global layer is the last escalation point, so there is no further layer to absorb the failure.

   See [Kernels → Exception handler resolution](../system/kernels.md#exception-handler-resolution) for the full layered semantics and the rationale for the per-layer difference.

```
throw NotFoundException("…")
        │
        ▼
ControllerExceptionHandler.report() + render() ──crash──▶ log handler crash + escalate ORIGINAL ─┐
        │                                                                                         │
        │ render returned null (or no handler declared)                                           │
        ▼ ◀───────────────────────────────────────────────────────────────────────────────────────┘
HttpExceptionHandler.report() + render() ───────crash──▶ log handler crash + negotiated 500
        │
        │ render returned null (or no mapping matched)
        ▼
DefaultExceptionHandler.render()                 ← framework default, JSON or HTML
```

The framework default never goes away — it remains the safety floor regardless of how many userland layers are registered. Userland handlers are purely additive.

### The single-log-entry rule

`report()` always runs **for the matching handler**, but only **one** log entry is written across the layer chain. The framework tracks an `alreadyReported` flag — once any layer's `report()` has fired, every subsequent layer's `report()` is skipped (even if those layers also match). This guarantees:

- Every exception that reaches a userland handler leaves a structured trail
- No duplicate log entries from per-controller + global + framework default all reporting the same error
- Handlers can return `ExceptionReport.suppress()` to opt out of writing a log entry while still flipping the flag — useful when an external integration (e.g. Sentry SDK) has already taken responsibility

### A listener's failure

An event listener that fails during `dispatch()` has its error rethrown as it is, so it reaches this flow as if the action had thrown it, and a mapping for its class matches. A listener that fails once a commit has stood does not reach it by default: the failure is logged, wrapped in `EventDeliveryFailedError`, and the request goes on. Under the `afterCommitHookFailure: "throw"` setting the call waiting on those hooks — the `commit()`, or inside a transaction the call that opened it — rejects with `AfterCommitHookError`, which does ([Events after a commit](../events/events-after-a-commit.md#when-a-delivery-fails)).

### What never reaches this flow

This flow catches what the request awaits. A failure from work the request started without awaiting it reaches none of these layers, and the client is not told of it:

- **A promise nothing awaits** that rejects, such as `void this.receipts.send(order)`, is an unhandled rejection. It is logged at `error`, and the server carries on, unless `app.unhandledRejections` is `'exit'`.
- **A throw from code the runtime calls directly**, such as a timer's callback or a `node:fs` callback, is an uncaught exception. It is logged at `fatal`, and the server shuts down gracefully and exits with code `1`.

Await what a request starts, and move work meant to happen later to `afterCommit()` or a queued job. What the framework does with each kind of failure is on [Uncaught failures](../system/uncaught-failures.md).

---

## The default framework handler

You do not need to configure anything. `DefaultExceptionHandler` is built into the kernel and handles all exceptions out of the box.

### Negotiated rendering (JSON vs HTML)

The default handler does not blindly emit JSON — it negotiates the error format the same way the rest of the framework does, using [`request.wantsJson()`](./http/content-negotiation.md#wantsjson-the-json-or-html-decision):

- **API and XHR clients** (`wantsJson()` is `true`) receive the JSON envelope documented below.
- **Browsers** receive an **HTML error page**: [a view of your own](#your-own-error-pages) when you mapped one to the status, and otherwise the framework's built-in page, which is minimal and self-contained — the status, the message, (for validation failures) the list of invalid fields, and [the request's id](./http/request.md#the-requests-id). It carries no stack traces and no internal detail, and every value is HTML-escaped.

The decision is automatic and applies to every error the default handler renders: thrown exceptions, `ValidationException` (422, unless it is [redirected back to its form](#a-failed-form-validation-is-redirected-back)), the database module's `RecordNotFoundError` (404) and `StaleEntityError` (409), the `404` / `405` routing outcomes, and the `406 Not Acceptable` raised by [`respondTo`](./http/content-negotiation.md#responding-in-multiple-formats-respondto) and [`.produces()`](./routing.md#producible-media-types-and-the-406-gate). Because the same URL can answer in either format, each of these responses carries `Vary: Accept`.

This negotiation belongs to the **framework default's** fallback rendering only. A userland handler whose `render()` returns an `HttpResponse` still wins outright and is never second-guessed; if you want your own handler to negotiate, branch on `context.request.wantsJson()` inside its `render()`.

### Your own error pages

The built-in HTML error page can be replaced, for one status or for all of them, with views of your own. Declare them as `errorViews` on the HTTP kernel in `bootstrap/HttpKernel.ts`: a view class for a status from 400 to 599, and one under `default` for every status with none of its own.

```typescript
// Illustrative — NotFoundView and ErrorView are views of your own.
export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly errorViews = {
        404: NotFoundView,
        default: ErrorView,
    };
}
```

An error view is an ordinary view, a class extending `View` from `voltis/view`, that takes `ErrorViewProps` from `voltis/http`, or no props at all:

| Prop | Type | Holds |
| --- | --- | --- |
| `status` | `number` | The response's status |
| `message` | `string` | What went wrong, without the status: `Not Found`, `Internal Server Error`, or, for an `HttpException`, its `clientMessage`, which is its own message unless it was given one for the client ([What the client is told](./exceptions.md#what-the-client-is-told)) |
| `fieldErrors` | `Readonly<Record<string, readonly string[]>>` | Each field's messages for a failed validation, and empty for every other error |
| `requestId` | `string \| null` | [The request's id](./http/request.md#the-requests-id), for a visitor to quote when reporting the failure; `null` when [`http.requestId.errorResponses` or `http.requestId.enabled`](./http/request.md#request-id-settings) is off |

These rules hold:

- **It applies wherever the default handler renders an HTML page:** an exception no handler of yours claimed, and a request that matched no route (`404`) or no method (`405`), which never reach your exception handlers at all. A client that wants JSON still gets the JSON envelope. A browser's page request that matched no route is answered by the [fallback route](./routing.md#the-fallback-route) instead, when the app has one.
- **An error view is shown no more than the built-in page shows.** Its props are the built-in page's own, so for a `500` the message is the generic one and never the error's.
- **An error view has no session to read**, whichever route failed, so one view behaves the same for a path with no route, which never had a session, and for a route that did. `old()`, `errors()`, `csrfInputField()` and `csrfMetaTag()` throw in it. `route()` and `url()` work, and write their links as paths, as they do in every view.
- **A view that fails to render gives way to the built-in page.** The failure is logged on the `HTTP` channel the first time each view class fails, for the life of the server process, so a broken error view never costs a visitor the error page and never fills the log.
- **Keys are checked at boot.** A key that is not `default` or a status from 400 to 599, a value that is not a view class, and a key mapped twice throw `InvalidErrorViewMappingError`.

The built-in page is a card with the status, the message, each field's messages for a failed validation, and the request's id. It names no colour of its own: it is drawn in the browser's background and text colours, light or dark as the visitor's device is set. When the configured content security policy uses a nonce, its own `<style>` block carries it, as a view's does.

A worked `NotFoundView` over the app's own layout, and what a shared layout must avoid since an error view has no session, are on [Views — Error pages](../views/error-pages.md).

### A failed form validation is redirected back

A `ValidationException` is not always a `422`. When a browser submits a form and its validation fails, the default handler sends the browser back to the page the form is on, with the errors and the submitted input flashed to the session, so that page can show the errors and fill the form in again. It does this when all of these hold:

- the request's method is not `GET` or `HEAD`;
- the request asks for an HTML page: `request.wantsHtml()` is true, which needs an `Accept` header that names `text/html`, as a browser's form submission sends;
- the request has a session (its route runs the session middleware).

Every other request gets the `422`: a script that asks for JSON, a `fetch()` that states no preference, a `GET` whose query string fails validation, and any route with no session.

The redirect is a `303 See Other`, so the browser fetches the form's page with a `GET` whatever method the form was submitted with. It goes where [`context.redirect.back()`](./redirects.md#going-back) goes: to the page the `Referer` header names when that page is the application's own, and to `/` otherwise. A [`referrerPolicy`](./redirects.md#when-the-browser-does-not-say-which-page) that hides the path between your own pages therefore sends every one of these redirects to `/`. The response carries `Vary: Accept`, since the same URL answers a JSON client with the `422`.

The input is flashed under the session's usual rule, so [password and token fields and uploaded files are left out](../session/flash-data-and-redirects.md#errors-and-input-for-a-form), by default. At most 64 KiB of input is flashed, measured as UTF-8 JSON; a larger submission, and input the session cannot hold, is sent back with its errors alone. A request whose body cannot be read is answered with the `422`.

An app that maps `ValidationException` to a handler of its own still wins, as with every other exception.

### A form left open too long is sent back too

A form refused by the CSRF check for a token that is no longer the session's, most often because its page stayed open until the session ended, is sent back the same way, when the browser marked it as sent from one of the application's own pages: a `303` to the form's page, with the message *This page was open for too long before the form was sent. Please send it again.* under the `_token` field. What was typed is flashed back only when the request arrived with a stored session. Every other token refusal is answered with the `403` ([CSRF protection — A form left open too long](../session/csrf.md#a-form-left-open-too-long)).

### JSON response envelope

For API and XHR clients, every exception becomes a JSON response with a `code`, a `message` and the request's id. The message is always prefixed with the HTTP status code:

```json
{ "code": "not_found", "message": "404 Not Found", "requestId": "5466fd4a-b6ff-4693-9c9d-d9c199eaecbb" }
```

`requestId` is [the request's id](./http/request.md#the-requests-id), the same value the response's `X-Request-Id` header carries, so a client can report either and the request's log records can be found. It is left out, never sent empty, when [`http.requestId.errorResponses` or `http.requestId.enabled`](./http/request.md#request-id-settings) is off. The bodies shown in the rest of this page leave it out for brevity.

### ValidationException — errors payload

`ValidationException` adds an `errors` key to the envelope:

```json
{
    "code": "validation_failed",
    "message": "422 The given data was invalid.",
    "errors": {
        "email": ["required", "must be a valid email address"]
    }
}
```

The browser client, [`voltis/client`](../frontend/client.md), reads this shape: a `422` whose body has an `errors` object, each field's messages a list of text. A `ValidationException` handler of your own that renames `errors`, or sends the messages in another shape, makes the client treat the `422` as a plain failure, thrown as `RequestFailedError`, rather than handing back each field's messages.

### Retry-After header

`TooManyRequestsException` and `ServiceUnavailableException` both support a `retryAfter` value. When provided, the handler automatically sets the `Retry-After` header:

```typescript
throw new TooManyRequestsException(60);  // Retry-After: 60
throw new ServiceUnavailableException(300);  // Retry-After: 300
```

### 404 and 405 routing outcomes

Routes that do not match are answered by the same handler, negotiated like every other error. Their JSON bodies:

| Outcome | Status | Body |
|---|---|---|
| Path not registered | 404 | `{ "code": "not_found", "message": "404 Not Found" }` |
| Path registered but wrong method | 405 | `{ "code": "method_not_allowed", "message": "405 Method Not Allowed" }` + `Allow` header |

One method is exempt from the 405: a plain `OPTIONS` request to a registered path receives the framework's [automatic `204 No Content` + `Allow` response](./routing.md#automatic-options-responses) instead of an error.

### Database errors — 404 and 409

The default handler gives a status to these errors of the database module, which carry none of their own:

| Error | Status | JSON body |
|---|---|---|
| [`RecordNotFoundError`](../database/errors.md#recordnotfounderror), and its subclass [`EntityNotFoundError`](../database/errors.md#entitynotfounderror) | 404 | `{ "code": "not_found", "message": "404 Not Found" }` |
| [`StaleEntityError`](../database/errors.md#staleentityerror) | 409 | `{ "code": "conflict", "message": "409 Conflict" }` |

- **A lookup that found nothing is a 404.** A repository's `findOrFail()`, and a repository query's `firstOrFail()`, throw `EntityNotFoundError` when no row matches; the query builder's `firstOrFail()` throws `RecordNotFoundError`, and so does a write's `returning(...).firstOrFail()` when the write touched no row. The body is the one an unmatched route gets.
- **A save that met a changed row is a 409.** A commit throws `StaleEntityError` when the UPDATE of a save or a restore matches no row — the row was deleted since this request loaded it, or, on a table with the `versionColumn` option, saved by someone else — and `expectVersion()` throws it for a version that no longer stands. Every reason gets the 409.
- **The bodies are generic.** `RecordNotFoundError`'s message carries the statement text and `StaleEntityError`'s names the table, so neither message reaches the client.
- **Neither is logged**, like every 4xx, and a browser gets the HTML error page, as for any error the default handler renders.

To answer them yourself:

- **A userland mapping runs first.** A global handler mapped to `RecordNotFoundError` catches `EntityNotFoundError` too, through the prototype chain; one mapped to `EntityNotFoundError` covers the repositories' lookups only. A per-controller handler sees them before either.
- **A call's own `notFound` replaces the error.** `findOrFail(id, { notFound: () => new NotFoundException('No post has that id.') })` throws that exception, which answers with its own status and message, and a repository query's `firstOrFail({ notFound })` takes one too ([Table repositories — Not found](../database/orm/table-repositories.md#not-found)).
- **A repository's `notFoundError()` override replaces it for that repository.** Every `findOrFail()` on the repository that passes no `notFound` throws what the override returns, answered as that error is — an `HttpException` with its own status, an application exception with a mapping of yours or else the default 500. A repository query's `firstOrFail()` has no key, so the override plays no part there.
- **A mapping takes over the logging too.** A handler's inherited `report()` logs every error it matches at `ERROR`, so a handler for an expected 404 or 409 returns `ExceptionReport.suppress()`, or an `info` report, from `report()`.

A global handler that answers JSON clients in the application's own words, and leaves browsers to the framework's 404 page:

```typescript
// shared/Interface/Exceptions/RecordNotFoundExceptionHandler.ts
import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, HttpStatus } from 'voltis/http';
import { RecordNotFoundError } from 'voltis/database';

export class RecordNotFoundExceptionHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        // A missing record is what the client asked for, not a fault.
        return ExceptionReport.suppress();
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof RecordNotFoundError && context.request.wantsJson())
        {
            return context.response.json(
                {
                    code: 'record_not_found',
                    message: 'Nothing exists at this address.',
                },
                HttpStatus.NOT_FOUND
            );
        }

        // A browser: the framework default renders its 404 page.
        return null;
    }
}
```

```typescript
// Illustrative — bootstrap/HttpKernel.ts, showing only its exceptionHandlers field
import type { ExceptionHandlerMapping } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { RecordNotFoundError } from 'voltis/database';
import { RecordNotFoundExceptionHandler } from '@shared/Interface/Exceptions/RecordNotFoundExceptionHandler';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        {
            exceptions: [RecordNotFoundError],
            handler: RecordNotFoundExceptionHandler,
        },
    ];
}
```

The same shape for an edit conflict, answering `StaleEntityError` in the application's words, is on [Optimistic locking](../database/orm/optimistic-locking.md). The console channel has defaults of its own ([Console — Exception handling](../console/exception-handling.md)).

### Logging behaviour

Only **5xx** exceptions are logged. 4xx exceptions are client errors — they are rendered silently without generating a log entry. The exceptions are the refusals whose reason the client is not told, each recorded at debug level so a wrong setting can be found: a request the [CSRF check](../session/csrf.md#finding-why-requests-are-refused) refused, with what the request said of where it came from, beside `app.url`'s origin; a request whose forwarded headers conflict, with what the edge proxy must send ([Trusted proxies](./http/trusted-proxies.md)); and a request for a host `http.trustedHosts` does not name, with the host ([Trusted hosts](./http/trusted-hosts.md)).

When a 5xx exception is logged, the framework writes to the `HTTP` channel at `ERROR` level with full request context:

```
ERROR  Unhandled exception on POST /api/orders
  context={ method="POST", url="/api/orders", statusCode=500 }
InternalServerErrorException: Failed to process payment.
    properties={ statusCode=500, … }
    at store (modules/Orders/Interface/Controllers/OrderController.ts:31)
    Caused by:
      Error: payment gateway timeout
        at charge (modules/Billing/Infrastructure/Services/PaymentGateway.ts:58)
```

The `url` is written with the value of every query parameter that may carry a secret replaced, as `?token=[hidden]`.

The `error` field is the thrown value itself, so the log writes all of it, as [Error serialisation](../logging/formatters.md#error-serialisation) describes: its name and message, its own fields on a `properties` line, its stack frames, and its cause chain when it was constructed with `{ cause: originalError }` — see [Error cause chaining](./exceptions.md#error-cause-chaining). In a JSON log, `context.error` holds the same, as a structured object.

---

## Per-controller exception handlers

> **Throwing from a controller?** You can use `throw new NotFoundException(...)` directly, or the terse controller helper methods — `this.notFound()`, `this.abort()`, `this.badRequest()`, and friends. The helpers are documented in [Exceptions → Controller helper methods](./exceptions.md#controller-helper-methods).

A `ControllerExceptionHandler` gives a single controller (and its subclasses) first chance to render an exception before the framework default runs.

Use one when:

- A module needs a domain-specific error shape different from the default `{ code, message }` envelope.
- A controller needs to enrich error responses with context only available at the controller level.
- You want different 404 shapes for different resources.

### Creating a handler

Extend `ControllerExceptionHandler` from `voltis/http`. Both `render()` and `report()` have default implementations — you override whichever suits your handler's role. `render()` defaults to returning `null` (pass-through to the next layer); `report()` defaults to logging at `ERROR` level with the error message and stack. What TypeScript does enforce is the return type of `report()` if you override it: it must return `ExceptionReport`, not `void`.

```typescript
// modules/Calendar/Interface/Controllers/Exceptions/CalendarControllerExceptionHandler.ts

import {
    Context,
    ControllerExceptionHandler,
    ExceptionReport,
    HttpResponse,
    NotFoundException,
} from "voltis/http";

export class CalendarControllerExceptionHandler extends ControllerExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.error(
            error instanceof Error ? error.message : "An unexpected calendar error occurred.",
            {
                error: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
            }
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof NotFoundException)
        {
            return context.response.json(
                {
                    error: "calendar_event_not_found",
                    message: error.message,
                    docs: "https://docs.example.com/calendar/errors",
                },
                404
            );
        }

        // Anything else: return null to pass it on — to the global handlers, then the framework default.
        return null;
    }
}
```

**How `render()` and `report()` interact:**

`render()` and `report()` have separate concerns and **both run** when the handler matches. There is no "render means no log" rule — a handler that renders a response still has its `report()` run, so rendering never loses the audit trail. The contract is:

- **`report()` runs first**, always, when the handler matches. It describes what gets logged. Returning `ExceptionReport.suppress()` is the explicit opt-out — useful for handlers that don't want a log entry (e.g. an expected 4xx) or where an external integration has already reported the error.
- **`render()` runs next.** If it returns an `HttpResponse`, that response is sent to the client and downstream layers are skipped. If it returns `null`, the exception bubbles to the next layer (with the already-reported flag set).

| Scenario | `report()` call | `render()` call | Log entries written |
|---|---|---|---|
| `render()` returns `HttpResponse` | Yes | Yes — response used | One (from this handler's `report()`, unless it returned `suppress()`) |
| `render()` returns `null` | Yes | Yes — bubbles | One (from this handler; downstream layers skip their `report()`) |
| Handler doesn't match | No | No | The next matching handler reports, or the framework default reports |

The single-log-entry rule across layers is preserved: only one layer's `report()` ever fires per request. Once it has fired, every downstream layer's `report()` is skipped automatically.

**Client-disconnect errors reach controller handlers first.** A handler that unwinds because the client vanished — an upstream `fetch` aborted by `request.signal`, or a [`request.bodyStream()`](./http/request-body-streaming.md) read rejecting mid-upload — throws an `AbortError` `DOMException`, and a matching controller-level handler sees it **before** the kernel's quiet-abort suppression can classify it. Routes that stream request bodies make this ordinary rather than rare: if your controller declares a broad handler, let abort-class errors pass through (`return null` from `render()`, `ExceptionReport.suppress()` from `report()`) so a departed client is not reported as an application error — the kernel then handles it quietly, as a debug-level entry.

---

## `ExceptionReport`

`report()` must return an `ExceptionReport` — it cannot return `void`. TypeScript enforces this. The value controls what gets logged and at what level.

Four factory methods cover every case:

```typescript
// Log at ERROR level (default for unexpected failures)
ExceptionReport.error("Payment gateway timeout.", { orderId: "ord_123" });

// Log at WARN level (degraded but not critical)
ExceptionReport.warn("Slow external API response.", { duration: 4200 });

// Log at INFO level (informational, expected in some scenarios)
ExceptionReport.info("User exceeded their quota.");

// Suppress logging entirely — a conscious, visible opt-out
ExceptionReport.suppress();
```

All factory methods accept an optional `context` object of structured key-value pairs that appear alongside the log message. The framework automatically includes `method` and `url` from the current request in every entry. `url` is the request's path and query, with the value of every query parameter whose name contains `token`, `password`, `secret` or `signature` replaced by `[hidden]`, so a link's one-time token or a signed URL's signature is never written to a log: `/reset-password?token=[hidden]`.

### When to suppress

`ExceptionReport.suppress()` is the explicit opt-out. Use it when the error is genuinely expected, already tracked elsewhere, or not worth logging. Because `suppress()` is harder to write than `error()`, the friction is intentional — it keeps accidental silent failures visible in code review.

### Attaching the handler to a controller

Declare `protected static exceptionHandler` on your controller's definition class:

```typescript
// modules/Calendar/Interface/Controllers/CalendarController.ts
// Illustrative — assumes a GetEventQuery and its GetEventHandler of the module's own
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { GetEventHandler } from '@modules/Calendar/Application/Queries/GetEvent/GetEventHandler';
import { GetEventQuery } from '@modules/Calendar/Application/Queries/GetEvent/GetEventQuery';
import { CalendarEventResource } from '@modules/Calendar/Interface/Resources/CalendarEventResource';
import { CalendarControllerExceptionHandler } from './Exceptions/CalendarControllerExceptionHandler';

export class CalendarControllerDefinition extends Controller
{
    protected static override exceptionHandler = CalendarControllerExceptionHandler;

    public constructor(private readonly getEventHandler: GetEventHandler)
    {
        super();
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.string().required());
        const event = await this.getEventHandler.handle(new GetEventQuery(id));

        if (event === null)
        {
            // A NotFoundException: the controller's handler sees it first.
            this.notFound('No calendar event has that id.');
        }

        return context.response.json({ data: CalendarEventResource.make(event) });
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

`GetEventHandler` answers a `GetEventQuery` with the event as a DTO, or `null` when no event has the id, and `CalendarEventResource` shapes the DTO for the response ([Resources](./http/resources.md)).

### Dependency injection

`ControllerExceptionHandler` is resolved through the service container, so it can have dependencies injected the same way controllers can — no extra wiring required:

```typescript
export class CalendarControllerExceptionHandler extends ControllerExceptionHandler
{
    public constructor(
        private readonly errorReporter: ErrorReporter,
        private readonly translator: Translator
    )
    {
        super();
    }

    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.error(
            error instanceof Error ? error.message : "An unexpected error occurred.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof NotFoundException)
        {
            return context.response.json(
                { error: "not_found", message: this.translator.translate("errors.not_found") },
                404
            );
        }

        return null;
    }
}
```

Concrete handler classes with no interface ambiguity are auto-resolved — no binding needed in `register()`. If your handler depends on an interface, bind it the same way you would for a controller dependency.

The handler is resolved using the request-scoped instance store for the current request, so any request-scoped services injected into it behave identically to those injected into controllers.

### Handling all exceptions

If you want the handler to catch every exception — not just typed `HttpException` subclasses — inspect the `error` parameter before narrowing:

```typescript
public override report(error: unknown, _context: Context): ExceptionReport
{
    // report() always fires first when the handler matches — before render().
    // Return suppress() to opt out of logging for specific cases.
    return ExceptionReport.error(
        error instanceof Error ? error.message : "An unexpected calendar error occurred.",
        { error: error instanceof Error ? error.message : String(error) }
    );
}

public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
{
    if (error instanceof NotFoundException)
    {
        return context.response.json({ type: "calendar_not_found" }, 404);
    }

    if (error instanceof Error)
    {
        // Generic runtime error — render a domain-specific 500.
        // report() has already fired above and written the log entry.
        await this.notifier.alert(error);
        return context.response.json({ type: "calendar_error" }, 500);
    }

    // Anything else passes through to the next layer for rendering.
    return null;
}
```

`report()` always fires first when the handler matches, regardless of what `render()` returns. To opt out of logging for a specific case, return `ExceptionReport.suppress()` from `report()`.

---

## Global exception handlers

Where a per-controller handler is scoped to one controller, a **global handler** is scoped to the whole app. Register one when:

- A particular exception type should produce a consistent shape across every controller (e.g. `ValidationException` should always look the same regardless of which module threw it).
- You want a domain-wide reporting hook — log every `ExternalServiceException` to a monitoring service, log every uncaught `Error` to an audit trail, etc.
- A module owns a family of domain exceptions and wants every request to render them the same way, regardless of which controller they bubble out of.
- You want the framework default response shape, but a custom log entry on top — see [Reporting-only handlers](#reporting-only-handlers) below.

Global HTTP handlers extend the `HttpExceptionHandler` class from `voltis/http`. The contract is identical to `ControllerExceptionHandler` — both define `render()` and `report()` — but global handlers mount at the app level. They can live in **`shared/Interface/Exceptions/`** for cross-cutting concerns or **`modules/<Module>/Interface/Exceptions/`** for handlers tied to one module's domain — see [File layout for global handlers](#file-layout-for-global-handlers) below for guidance on choosing.

> **Channel-agnostic root.** `HttpExceptionHandler` extends a channel-agnostic `ExceptionHandler<ContextType>` base from `voltis/exceptions`. Each channel has its own subclass of that base, with a render contract appropriate to the channel: the console channel's is `ConsoleExceptionHandler` from `voltis/console`, whose `render()` returns an exit code, or `null` to pass through ([Console — Exception handling](../console/exception-handling.md)), and the job channel's is `JobExceptionHandler` from `voltis/job`, whose `render()` returns a `JobOutcome`, or `null` to pass through ([Failures and retries](../queue/failures-and-retries.md)). HTTP userland never has to think about the base directly; it extends `HttpExceptionHandler` from `voltis/http` and gets the right context and response types automatically.

### Creating a handler

```typescript
// shared/Interface/Exceptions/ValidationExceptionHandler.ts

import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, HttpStatus } from 'voltis/http';
import { ValidationException } from 'voltis/validation';

export class ValidationExceptionHandler extends HttpExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.info(
            error instanceof Error ? error.message : "Validation failed.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof ValidationException)
        {
            // `ValidationException` is channel-agnostic and lives in
            // `voltis/validation`. The conventional HTTP mapping is
            // 422 Unprocessable Entity — prefer the named constant
            // over a literal `422` so the convention is grep-able
            // and stays consistent if the framework default changes.
            return context.response.json(
                {
                    code: "validation_failed",
                    message: error.message,
                    errors: error.errors,   // the key voltis/client reads a 422's messages from
                },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        return null;
    }
}
```

### Declaring on `bootstrap/HttpKernel.ts`

Global exception handlers live on the `exceptionHandlers` field of your userland `HttpKernel` class. The framework's `HttpKernelDefinition` base owns the registration plumbing — your subclass just declares the array.

```typescript
// bootstrap/HttpKernel.ts

import type { ExceptionHandlerMapping, MiddlewareReference } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { ValidationException } from 'voltis/validation';
import { ValidationExceptionHandler } from '@shared/Interface/Exceptions/ValidationExceptionHandler';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [/* ... */];
    protected override readonly globalAfterMiddleware: readonly MiddlewareReference[] = [/* ... */];

    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        {
            exceptions: [ValidationException],
            handler: ValidationExceptionHandler,
        },
    ];
}
```

`bootstrap/App.ts` passes `new HttpKernel()` into the `App`'s `kernels` constructor option — see [Kernels](../system/kernels.md) for the full bootstrap flow.

### Multiple exceptions per handler

A single handler can catch any number of exception types — list them all in the `exceptions` array:

```typescript
{
    exceptions: [ExternalServiceException, TimeoutException, RateLimitException],
    handler: ExternalServiceExceptionHandler,
}
```

A subclass of any class in the array matches automatically — the framework walks the thrown exception's prototype chain looking for a registered ancestor.

### Dispatch rule: closest registered ancestor wins

At boot, every `exceptions` entry across every mapping is flattened into a single class-keyed index. When an exception is thrown the framework walks its prototype chain and dispatches to the **closest registered ancestor**. This means:

- **Specific always beats general — automatically.** Registration order is irrelevant.
- **No "register specific before general" foot-gun.** You can list mappings in whatever order makes the file most readable.
- **Each exception class can be mapped to at most one handler.** Duplicates are rejected at boot with `DuplicateExceptionMappingError` so the misconfiguration surfaces before any request is served.

For example:

```typescript
// Illustrative — bootstrap/HttpKernel.ts; assumes a ValidationExceptionHandler and a GenericHttpErrorHandler of your own
import type { ExceptionHandlerMapping } from 'voltis/http';
import { HttpException, HttpKernelDefinition } from 'voltis/http';
import { ValidationException } from 'voltis/validation';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        // Order doesn't matter — specific still wins.
        { exceptions: [HttpException],       handler: GenericHttpErrorHandler },
        { exceptions: [ValidationException], handler: ValidationExceptionHandler },
    ];
}
```

Throw `ValidationException`: the prototype walk hits `ValidationException` first and dispatches to `ValidationExceptionHandler`. `GenericHttpErrorHandler` never sees it. (Note: `ValidationException` is channel-agnostic and lives in `voltis/validation` — it does not extend `HttpException`. The HTTP layer's `DefaultExceptionHandler` translates it to a 422 response at the boundary.)

Throw `BadRequestException` (which extends `HttpException` but is not registered directly): the walk skips past `BadRequestException` (not registered), reaches `HttpException`, and dispatches to `GenericHttpErrorHandler`.

### Duplicate registrations are rejected at boot

If the same exception class appears in two different mappings — even if both point at the same handler — the framework throws `DuplicateExceptionMappingError` during `HttpKernel` construction:

```typescript
// Illustrative — bootstrap/HttpKernel.ts; assumes a ValidationExceptionHandler and an AuditExceptionHandler of your own
import type { ExceptionHandlerMapping } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { ValidationException } from 'voltis/validation';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        { exceptions: [ValidationException], handler: ValidationExceptionHandler },
        { exceptions: [ValidationException], handler: AuditExceptionHandler },  // ← rejected at boot
    ];
}
```

The error names the conflicting exception and both handlers, so the fix is unambiguous: pick one handler for that exception class and remove the duplicate entry.

### Reporting-only handlers

A handler that overrides only `report()` (leaving the default no-op `render()`) is a **reporting-only handler**. It logs and falls through to the framework default for the response shape.

```typescript
// shared/Interface/Exceptions/AuditExceptionHandler.ts

import type { Context } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';

export class AuditExceptionHandler extends HttpExceptionHandler
{
    public override report(error: unknown, context: Context): ExceptionReport
    {
        return ExceptionReport.warn(
            "Audit: unhandled exception passed through application layer.",
            {
                error: error instanceof Error ? error.message : String(error),
                method: context.request.method,
                path: context.request.path,
            }
        );
    }
}
```

Use this pattern for:

- **Application audit logs** — exceptions that bubble past your specific handlers leave a structured trail without changing the response shape.
- **Sentry / monitoring integrations** — see the dedicated guidance below.
- **Metrics counters** — increment a counter on each matched exception class.

#### External error reporting (Sentry, monitoring) — design guidance

The cleanest long-term architecture is to **send errors to external services through a logger transport**, not from `report()` itself:

```typescript
// Illustrative — SentryTransport is a custom transport of your own, added once
// from a module's boot() hook, which runs after the logger is configured:
log().addTransport(new SentryTransport());

// Handlers stay focused on their domain concern:
public override report(error: unknown, context: Context): ExceptionReport
{
    return ExceptionReport.error("Calendar sync failed.", { syncId: 123 });
}
```

A custom transport implements `TransportContract`, or extends `AbstractTransport`, from `voltis/logging` ([Writing a custom transport](../logging/transports.md#writing-a-custom-transport)). The logger hands it every record, from every channel, that passes the configured level and the transport's own `minimumLevel` (unless a transport before it stops [bubbling](../logging/transports.md#handler-bubbling)), so every error path benefits — handlers, the framework default, console commands on the [application tier](../console/serve-and-production.md#the-two-dispatch-tiers) and jobs all reach Sentry the same way. Handlers don't need to know Sentry exists. Logging and response shaping stay decoupled.

**Without a transport**, calling the SDK directly from `report()` also works:

```typescript
public override report(error: unknown, context: Context): ExceptionReport
{
    Sentry.captureException(error);            // ← side effect, allowed
    return ExceptionReport.error("…", { … });  // ← still required
}
```

You're allowed to do side-effecting work inside `report()` — the contract only requires you to return an `ExceptionReport`. But two caveats:

- If you want to avoid a duplicate log entry alongside the Sentry call, return `ExceptionReport.suppress()`. This keeps the single-log flag set so downstream layers still skip their own `report()`, but writes nothing to the local log.
- **Don't call external services from `render()`.** `render()` is purely for response shaping; mixing logging or external transmission in there couples concerns and breaks the symmetry the framework relies on.

**Single-log-entry rule:** reporting-only handlers respect `alreadyReported`. If a per-controller handler already reported the exception, the global reporting-only handler's `report()` is **skipped** to avoid double-logging. This means a global reporting-only handler does not always fire — if you need always-on logging regardless of upstream layers, do it inside the per-controller handler's `report()` (or your own logging middleware).

> Pairing reporting-only with a catch-all exception class (e.g. `[Error]` or `[HttpException]`) is the canonical pattern for app-wide audit logging. See [Catch-all handlers — when and how](#catch-all-handlers--when-and-how) below for the safety considerations and recommended shape.

### Catch-all handlers — when and how

It is possible — and supported — to register a single handler that runs for **every exception** in your app. The dispatch rule (closest registered ancestor wins) means catch-alls coexist safely with specific handlers: any specific handler still preempts the catch-all, and the catch-all only sees what no specific handler claimed.

This section documents the pattern, when to reach for it, and where the sharp edges are.

#### Two ways to write a catch-all

```typescript
// Option A — register against the JS root error class.
//          Catches LITERALLY everything thrown via `throw new SomeError(...)`,
//          including non-HTTP exceptions raised from controllers, services,
//          middleware, etc.
{ exceptions: [Error], handler: AuditExceptionHandler }

// Option B — register against HttpException to catch every HTTP error
//          (less broad: the HTTP exception classes, thrown by your code
//          or raised by the framework for a broken protocol contract).
{ exceptions: [HttpException], handler: AuditExceptionHandler }
```

Pick `[Error]` when you want a single hook for **every** exception including unexpected non-HTTP errors (e.g. a bare `throw new TypeError(...)` from a service). Pick `[HttpException]` when you only care about deliberate HTTP-shaped errors and want non-HTTP exceptions to fall through to the framework default untouched. The channel-agnostic errors the default handler gives a status to — `ValidationException`, `InvalidHttpDateError`, `RecordNotFoundError` and `StaleEntityError` — do not extend `HttpException`, so `[HttpException]` does not see them.

#### Default behaviour without a catch-all

Out of the box you do **not** need a catch-all. The framework's `DefaultExceptionHandler` is the unconditional safety floor for everything no userland handler claims:

- Renders every exception type, as the `{ code, message }` JSON envelope or an HTML error page, negotiated per client
- Logs 5xx errors to the HTTP channel automatically
- Sets `Retry-After`, `Allow`, and similar headers where applicable

A catch-all is for **customising** what happens to exceptions no specific handler claims — it is not a safety net, because the framework already provides one.

#### When a catch-all is appropriate

| Use case | Pattern | Why it fits |
|---|---|---|
| App-wide audit log (every exception leaves a trail) | Reporting-only handler on `[Error]` | Adds a domain-specific log entry; framework default still shapes the response. |
| Sentry / external monitoring | Reporting-only handler on `[Error]` | Forwards to the external service; response shape unchanged. |
| Domain-wide HTTP envelope override (every HTTP error follows our company's response convention) | Render+report handler on `[HttpException]` | Replaces the framework default's JSON shape across every HTTP error type. |
| "Wrap all unexpected errors with our own request id" | Render+report handler on `[Error]`, narrowly customising the 500 case | Targeted reshape; specific 4xx handlers still preempt. |

#### When a catch-all is the wrong tool

| Anti-pattern | What goes wrong | Better approach |
|---|---|---|
| Catch-all `[Error]` with broad `render()` overrides | Reshapes responses for exception types you've never seen, including framework-thrown types you don't want to touch. | Register specific exception classes you actually want to reshape. Leave the rest to the framework default. |
| Catch-all relied on for "make sure errors are logged" | Already provided by the framework default for 5xx — adding a catch-all just to get a log entry is redundant. | Trust the framework default. Add a catch-all only when you need to *enrich* the log (extra context, external service, audit format). |
| Catch-all paired with `render()` that swallows exceptions silently | Hides bugs by always returning a generic response, even for unexpected runtime errors. | Use `instanceof` checks inside `render()` and return `null` for anything not deliberately handled, so unexpected errors still surface via the framework default. |
| Multiple overlapping catch-alls (`[Error]` and `[HttpException]` registered to two different handlers) | Confusing dispatch — `HttpException`-derived errors hit one, plain `Error` hits another. | Pick one. Combine the concerns into a single catch-all if both are reporting-only. |

#### Best-practice catch-all (reporting-only on `[Error]`)

The safest, most useful shape — covers audit / Sentry / monitoring without the foot-guns of a custom `render()`:

```typescript
// shared/Interface/Exceptions/AuditExceptionHandler.ts

import type { Context } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';

export class AuditExceptionHandler extends HttpExceptionHandler
{
    // Reporting-only — no render() override. The framework default still
    // shapes every response. We only add a domain-specific log entry.
    public override report(error: unknown, context: Context): ExceptionReport
    {
        return ExceptionReport.warn(
            "Audit: exception bubbled past specific handlers.",
            {
                error: error instanceof Error ? error.message : String(error),
                method: context.request.method,
                path: context.request.path,
            }
        );
    }
}
```

```typescript
// Illustrative — bootstrap/HttpKernel.ts; assumes a ValidationExceptionHandler and an AuditExceptionHandler of your own
import type { ExceptionHandlerMapping } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { ValidationException } from 'voltis/validation';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        // Specific handlers first (order doesn't matter for dispatch — listed
        // first here purely for readability)
        { exceptions: [ValidationException], handler: ValidationExceptionHandler },

        // Catch-all reporting-only handler — sees only what specific handlers
        // didn't claim, thanks to the closest-ancestor-wins dispatch rule.
        { exceptions: [Error],               handler: AuditExceptionHandler },
    ];
}
```

What this gives you:

- ✅ Every exception leaves an audit log entry (via `AuditExceptionHandler.report()`)
- ✅ `ValidationException` still gets the custom validation response shape (specific handler wins)
- ✅ Every other exception still gets the framework default's response (no `render()` override on the catch-all)
- ✅ Single-log-entry rule preserved — if a per-controller handler already reported, the audit handler's `report()` is skipped

#### Mental shortcut

> Catch-all handlers are an opt-in tool, not a default. Reach for them when you need to *enrich* what happens for "everything else" — typically to add a log entry or audit hook. Avoid them for *response-shape* changes unless you're confident your `instanceof` filter is tight. The framework default is always the real safety floor; userland handlers (specific or catch-all) only run on top.

### File layout for global handlers

A global handler can live in **two places**, depending on how broadly its concerns reach. Both are first-class — a `bootstrap/HttpKernel.ts` mapping can reference handlers from either location, and they compose freely in the same `exceptionHandlers` array.

| Scope | Location | Choose when |
|---|---|---|
| App-wide (cross-cutting) | `shared/Interface/Exceptions/<Name>ExceptionHandler.ts` | The handler is not tied to any one module — e.g. `ValidationException` should look the same regardless of which module threw it, or you want a single audit-log handler for the whole app. |
| Module-scoped | `modules/<Module>/Interface/Exceptions/<Name>ExceptionHandler.ts` | The handler is meaningful only in the context of one module's domain — e.g. a `CalendarSyncException` family that exists inside the Calendar module and only the Calendar module knows how to render. The handler still mounts globally, but its code lives next to the module that owns the exception family. |

```tree
shared/
  Interface/
    Exceptions/
      ValidationExceptionHandler.ts        ← app-wide, shared concerns
      AuditExceptionHandler.ts             ← app-wide, reporting-only

modules/
  Calendar/
    Interface/
      Exceptions/
        CalendarSyncExceptionHandler.ts    ← module-scoped, Calendar-specific
```

#### Why module-scoped global handlers exist

A per-controller handler is the right fit when the special behaviour applies to **one controller**. But sometimes a module has a family of exceptions that *every* controller in the module should respond to in the same way — and that domain knowledge belongs inside the module, not in `shared/`. A module-scoped global handler keeps the handler code colocated with the exception classes and module services it understands, while still mounting at the app level so every request benefits from it.

Example — a Calendar module with its own `CalendarSyncException` family, whose exceptions carry a `retryAfterSeconds` field of the module's own:

```typescript
// modules/Calendar/Interface/Exceptions/CalendarSyncExceptionHandler.ts

import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';
import { CalendarSyncException } from '@modules/Calendar/Domain/Exceptions/CalendarSyncException';

export class CalendarSyncExceptionHandler extends HttpExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.warn(
            "Calendar sync failed.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof CalendarSyncException)
        {
            return context.response.json(
                {
                    code: "calendar_sync_failed",
                    message: error.message,
                    retryAfterSeconds: error.retryAfterSeconds,
                },
                503
            );
        }

        return null;
    }
}
```

Registered the same way — by importing it into `bootstrap/HttpKernel.ts` and adding it to the `exceptionHandlers` field:

```typescript
// bootstrap/HttpKernel.ts

import type { ExceptionHandlerMapping } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { ValidationException } from 'voltis/validation';
import { ValidationExceptionHandler } from '@shared/Interface/Exceptions/ValidationExceptionHandler';
import { CalendarSyncException } from '@modules/Calendar/Domain/Exceptions/CalendarSyncException';
import { CalendarSyncExceptionHandler } from '@modules/Calendar/Interface/Exceptions/CalendarSyncExceptionHandler';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        // App-wide handler from shared/
        { exceptions: [ValidationException], handler: ValidationExceptionHandler },

        // Module-scoped handler from modules/Calendar/
        { exceptions: [CalendarSyncException], handler: CalendarSyncExceptionHandler },
    ];
}
```

Both handlers participate in the same prototype-chain dispatch. The location of the handler file (`shared/` vs `modules/<Module>/`) has no effect on dispatch — only which exception classes you register, and the inheritance relationships between them, determine which handler runs.

#### Naming convention

`<Domain>ExceptionHandler` (no `Global` infix) for both locations. The registration in `exceptionHandlers` conveys the scope. Per-controller handlers retain the `<Controller>ControllerExceptionHandler` convention — the `Controller` qualifier is what distinguishes the two kinds.

#### Discoverability

Files in either location are picked up automatically by the AST scanner at build time, so the DI container can resolve them with constructor-injected dependencies — no manual binding needed for concrete classes.

### Dependency injection

Global handlers are resolved through the service container (request-scoped instance store), so constructor-injected dependencies work the same way as for controllers and per-controller handlers — no manual binding required for concrete classes.

```typescript
export class ValidationExceptionHandler extends HttpExceptionHandler
{
    public constructor(
        private readonly translator: Translator
    )
    {
        super();
    }

    // ... uses this.translator inside render() / report()
}
```

---

## Static inheritance

`exceptionHandler` is a static property, so it is inherited by subclasses automatically. Declare it once on a shared base controller and every concrete subclass picks it up without redeclaring:

```typescript
export abstract class AuthenticatedControllerDefinition extends Controller
{
    protected static override exceptionHandler = AuthenticatedControllerExceptionHandler;
}

// Both inherit the handler from AuthenticatedControllerDefinition:
export class ProfileControllerDefinition extends AuthenticatedControllerDefinition { ... }
export class SettingsControllerDefinition extends AuthenticatedControllerDefinition { ... }
```

A concrete subclass can override the handler by declaring its own `exceptionHandler`:

```typescript
export class AdminControllerDefinition extends AuthenticatedControllerDefinition
{
    // Overrides the base handler for admin-specific error shapes.
    protected static override exceptionHandler = AdminControllerExceptionHandler;
}
```

---

## File layout convention

Place exception handler files inside the controller's `Exceptions/` directory:

```tree
modules/Calendar/Interface/Controllers/
  CalendarController.ts
  Exceptions/
    CalendarControllerExceptionHandler.ts
```

The naming convention is `<Name>ControllerExceptionHandler` — matching the controller name and adding the `ControllerExceptionHandler` suffix. This makes the handler easy to find from the controller file name.

Because handler files live inside `modules/`, the AST scanner includes them at build time and they are auto-discoverable by the DI container — no manual registration required.

---

## `render()` is optional and async

`render()` is non-abstract on both `ControllerExceptionHandler` and the global `HttpExceptionHandler`. The default implementation returns `null`, which lets the exception fall through to the next layer.

You only need to override `render()` when you actually want to shape the response. A handler that overrides only `report()` is a [reporting-only handler](#reporting-only-handlers) — it logs and falls through.

**Don't log inside `render()`.** Logging is `report()`'s concern. Keeping `render()` focused on response-shaping makes both methods independently testable and avoids duplicate log entries when handlers stack.

`render()` returns `Promise<HttpResponse | null>` (it is async). This means your handler can perform asynchronous work before responding — database lookups, external API calls, cache reads — without any extra ceremony:

```typescript
public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
{
    if (error instanceof NotFoundException)
    {
        const suggestion = await this.suggestionService.findAlternative(
            context.request.params.id
        );

        return context.response.json(
            {
                code: "not_found",
                message: error.message,
                suggestion: suggestion ?? null,
            },
            404
        );
    }

    return null;
}
```

---

## `report()` is optional, with a sensible default

`report()` is non-abstract on the channel-agnostic `ExceptionHandler<ContextType>` base, so the userland subclasses (`ControllerExceptionHandler`, `HttpExceptionHandler`, the console channel's `ConsoleExceptionHandler` and the job channel's `JobExceptionHandler`) inherit a working default.

**Default behaviour** — when you don't override `report()`:

- Returns `ExceptionReport.error(error.message, { error: error })` for any thrown `Error`: the entry's context holds the error itself, so the log writes its stack, its own fields and its cause chain
- Returns `ExceptionReport.error(String(value), { error: value })` for non-`Error` thrown values, the value written as [How each value is written](../logging/formatters.md#how-each-value-is-written) describes
- Writes one log entry at `ERROR` level: to the `HTTP` channel from an HTTP handler, to the `Console` channel from a console handler, and to the `Queue` channel from a job handler

This means **a handler with only a `render()` override still gets a log entry for free**, and a handler with no overrides at all is a thin "log everything I match at error level" hook. No accidental silent failures.

**Override `report()` when you want to:**

- Log at a different level (`ExceptionReport.warn`, `.info`) — typical for handlers covering 4xx client errors that aren't framework bugs
- Add structured context fields (`{ orderId, customerId, ... }`)
- Customise the log message
- Suppress logging entirely with `ExceptionReport.suppress()`

`report()` always returns an `ExceptionReport` — it cannot return `void`. This is a compile-time guarantee. The framework makes it hard to accidentally swallow exceptions: you must explicitly choose between logging at a specific level or calling `ExceptionReport.suppress()` to declare the silence intentional. A `suppress()` call says "I know this error is not worth logging" — easy to spot and question in code review.

**Summary of the reporting contract:**

| `render()` returns | `report()` called? | Log entry written by |
|---|---|---|
| `HttpResponse` | Yes (always for the matching handler) | The framework, using the `ExceptionReport` your `report()` returned |
| `null` | Yes (always for the matching handler) | Same — and the exception bubbles to the next layer with single-log flag set |
| Handler doesn't match | No | The next matching handler's `report()`, or the framework default |

**The single-log-entry rule** keeps `report()` from running multiple times across layers. Once it has fired in any layer, every subsequent layer's `report()` is skipped — even when their `render()` runs to produce a response.

### What runs when you override different combinations

`report()` and `render()` are independent and both have sensible defaults. Combine them however you need — but understand what each combination means in practice:

| Userland override | What actually runs | Log written by | Response shape |
|---|---|---|---|
| **Both** `report()` and `render()` overridden | Both your overrides (in that order) | Your `report()` | Your `render()` |
| **Only `report()`** overridden — *reporting-only* | Your `report()` + inherited `render()` returning `null` | Your `report()` | Framework default renders |
| **Only `render()`** overridden | Inherited default `report()` + your `render()` | Inherited default at `ERROR` level | Your `render()` |
| **Neither** overridden — *empty handler* | Both inherited defaults — `ERROR` log + `null` render | Inherited default at `ERROR` level | Framework default renders |
| **Handler not registered** for this exception class | Framework default `report()` + `render()` | Framework default (skips 4xx, logs 5xx at `ERROR`) | Framework default renders |

#### What the framework default does (no userland handler involved)

When no userland handler matches the thrown exception, the framework default takes over:

- **`render()`** — produces the standard `{ code, message }` JSON envelope, or an HTML error page for a browser, based on the exception type and status code. Sets `Retry-After` / `Allow` headers where applicable.
- **`report()`** — applies status-code-aware logging:
  - **5xx exceptions:** logged to the HTTP channel at `ERROR` level with full request context.
  - **4xx exceptions:** **not logged.** Client errors are not framework bugs — silent rendering keeps the log clean.
  - **Non-`HttpException` errors:** treated as 5xx for logging purposes (logged at `ERROR`), except the channel-agnostic errors the default handler answers with a 4xx — `ValidationException`, `InvalidHttpDateError`, `RecordNotFoundError` and `StaleEntityError` — which are not logged.

This is more sophisticated than the inherited userland default, which logs everything at `ERROR` regardless of the error's nature.

#### Anti-pattern: never register an empty handler

```typescript
// ⚠️ Don't do this.
class MyHandler extends HttpExceptionHandler {}

// bootstrap/HttpKernel.ts
export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        { exceptions: [HttpException], handler: MyHandler },
    ];
}
```

An empty handler is **not** a no-op. It short-circuits the framework default's smarter logging (which skips 4xx) by replacing it with the inherited userland default (which logs everything at `ERROR`). The result: every 4xx client error now floods your logs as if it were a server bug.

**If you want the framework default's behaviour, don't register a handler at all.** The framework default is always the safety floor — userland registrations are purely additive and only useful when you're customising something. Register a handler only when you actually intend to:

- Reshape the response (override `render()`)
- Change the log level or shape (override `report()` — typical for 4xx where you want `info` instead of `error`)
- Add an external integration (Sentry, audit trail) — usually a reporting-only handler at `[Error]` or `[HttpException]`
- Route to a domain-specific renderer for a custom exception family

If none of those apply, leave the slot empty.

---

## Full example

```typescript
// modules/Calendar/Interface/Controllers/Exceptions/CalendarControllerExceptionHandler.ts
import type { Context, HttpResponse } from 'voltis/http';
import { ControllerExceptionHandler, ExceptionReport, HttpStatus, NotFoundException } from 'voltis/http';
import { ValidationException } from 'voltis/validation';

export class CalendarControllerExceptionHandler extends ControllerExceptionHandler
{
    // Runs first whenever this handler matches, whatever render() returns.
    public override report(error: unknown, context: Context): ExceptionReport
    {
        // The client errors render() answers below are expected, not faults.
        if (error instanceof NotFoundException || error instanceof ValidationException)
        {
            return ExceptionReport.suppress();
        }

        // A client that went away is not an application error either.
        if (context.request.signal.aborted && error instanceof DOMException && error.name === 'AbortError')
        {
            return ExceptionReport.suppress();
        }

        return ExceptionReport.error(
            error instanceof Error ? error.message : 'An unexpected calendar error occurred.',
            {
                error: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
            }
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof NotFoundException)
        {
            return context.response.json(
                {
                    code: 'calendar_event_not_found',
                    message: error.message,
                },
                HttpStatus.NOT_FOUND
            );
        }

        if (error instanceof ValidationException)
        {
            return context.response.json(
                {
                    code: 'calendar_validation_failed',
                    message: error.message,
                    errors: error.errors,   // the key voltis/client reads a 422's messages from
                },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        // Anything else: return null to pass it on — to the global handlers, then the framework default.
        // report() above has already decided how it is logged.
        return null;
    }
}
```

```typescript
// modules/Calendar/Interface/Controllers/CalendarController.ts
// Illustrative — assumes a GetEventQuery and its GetEventHandler of the module's own
import { config } from 'voltis/config';
import type { IanaTimeZone } from 'voltis/datetime';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { CreateEventAction } from '@modules/Calendar/Application/Actions/CreateEvent/CreateEventAction';
import { CreateEventHandler } from '@modules/Calendar/Application/Actions/CreateEvent/CreateEventHandler';
import { GetEventHandler } from '@modules/Calendar/Application/Queries/GetEvent/GetEventHandler';
import { GetEventQuery } from '@modules/Calendar/Application/Queries/GetEvent/GetEventQuery';
import { CreateEventRequest } from '@modules/Calendar/Interface/Requests/CreateEventRequest';
import { CalendarEventResource } from '@modules/Calendar/Interface/Resources/CalendarEventResource';
import { CalendarControllerExceptionHandler } from './Exceptions/CalendarControllerExceptionHandler';

export class CalendarControllerDefinition extends Controller
{
    protected static override exceptionHandler = CalendarControllerExceptionHandler;

    public constructor(
        private readonly getEventHandler: GetEventHandler,
        private readonly createEventHandler: CreateEventHandler
    )
    {
        super();
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        const id = await context.request.paramAs('id', v.string().required());
        const event = await this.getEventHandler.handle(new GetEventQuery(id));

        if (event === null)
        {
            this.notFound('No calendar event has that id.');
        }

        return context.response.json({ data: CalendarEventResource.make(event) });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(CreateEventRequest);

        // The event's date is when it starts, read in the app's time zone.
        const date = input.startsAt.atZone(config.getOrFail<IanaTimeZone>('app.timezone')).toLocalDateTime();
        const id = await this.createEventHandler.handle(new CreateEventAction(input.title, date));

        return context.response.json({ data: { id: id } }, HttpStatus.CREATED);
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

`GetEventHandler` answers a `GetEventQuery` with the event as a DTO or `null`, and `CreateEventHandler` carries out a `CreateEventAction` and hands back the new event's id. A failed `validate()` throws `ValidationException`, which the handler above shapes; an unknown id is the controller's own `NotFoundException`.

---

## Related

- [Exceptions](./exceptions.md) — the full list of throwable exception classes and controller helper methods.
- [Pagination — Errors](../pagination/errors.md#invalidcursorexception) — `InvalidCursorException`, the one framework-raised `HttpException` that lives outside `voltis/http`, and how the default handler renders it.
- [Controllers](./controllers.md) — controller actions, DI, and the response contract.
- [Redirects — Going back](./redirects.md#going-back) — where the redirect after a failed form validation goes, and the rules `back()` follows.
- [Flash data and redirects](../session/flash-data-and-redirects.md) — the errors and old input that redirect flashes, and how the next request reads them.
- [Content negotiation — `wantsHtml()`](./http/content-negotiation.md#wantshtml-did-the-client-ask-for-a-page) — the check that tells a browser's form from a script.
- [Middleware](./middleware.md) — throwing from middleware.
- [Uncaught failures](../system/uncaught-failures.md) — the failures that escape this flow, from work a request did not await, and what the framework does with them.
- [Kernels — Exception handler resolution](../system/kernels.md#exception-handler-resolution) — where `HttpKernel.exceptionHandlers` sits in the request lifecycle, and the per-layer crash semantics in full.
- [Request lifecycle](../architecture/request-lifecycle.md) — the full request pipeline the three-layer exception dispatch unwinds into.
- [Errors — `RecordNotFoundError`](../database/errors.md#recordnotfounderror) — the not-found family, `EntityNotFoundError` included, and its fields.
- [Optimistic locking](../database/orm/optimistic-locking.md) — what makes a commit throw `StaleEntityError`, and a 409 mapping in the application's own words.
- [Failures and retries](../queue/failures-and-retries.md) — the job channel's handlers: `JobOutcome`, the `JobKernel` mappings and the default that retries, then fails.
- [Table repositories — Not found](../database/orm/table-repositories.md#not-found) — `findOrFail()`, its `notFound`, and a repository's `notFoundError()`.
