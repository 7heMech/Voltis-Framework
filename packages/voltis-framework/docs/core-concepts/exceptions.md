# Exceptions

Voltis provides a set of typed HTTP exception classes for the interface layer: a controller, a middleware or a route handler throws one to end the request with a particular status. When one escapes, the framework catches it and turns it into the matching error response — JSON for an API client, an HTML error page for a browser ([Negotiated rendering](./exception-handling.md#negotiated-rendering-json-vs-html)).

Code in the domain and application layers does not import `voltis/http`: it throws its own `DomainException` or `AppException`, which the interface layer translates to a status ([Domain and application exceptions](#domain-and-application-exceptions)), and the framework's default handler answers the database module's not-found and stale-save errors with a 404 and a 409, unless the app maps them itself ([Exception handling — Database errors](./exception-handling.md#database-errors--404-and-409)).

---

## Why throw instead of returning a response?

Throwing an exception is cleaner than building an error response by hand at every point a request can fail, and it lets code with no access to `context.response` end the request. A repository's `findOrFail()` is the everyday case: it throws when no row has the key, and the framework answers with a 404.

```typescript
// Illustrative — PostController's show action, over the Blog module's PostRepository and PostResource

// Without exceptions — every action checks for null and builds the error response itself
public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).find(id);

    if (post === null)
    {
        return context.response.json({ code: 'not_found', message: '404 Not Found' }, HttpStatus.NOT_FOUND);
    }

    return context.response.json({ data: PostResource.make(post) });
}

// With exceptions — findOrFail() throws, and the framework answers with a 404
public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.with(this.posts.relations.author).findOrFail(id);

    return context.response.json({ data: PostResource.make(post) });
}
```

The exception propagates up the call stack and the framework handles it. The same holds below the controller, where no HTTP knowledge is needed: an application handler that loads through a repository lets its not-found error propagate, and throws an `AppException` of its own for a business failure ([Throwing from outside controllers](#throwing-from-outside-controllers)). The repository side is on [Table repositories](../database/orm/table-repositories.md).

---

## Available exception classes

All exception classes are imported from `voltis/http`.

| Class | Status | Default message | Code |
|---|---|---|---|
| `BadRequestException` | 400 | `Bad Request` | `bad_request` |
| `UnauthorisedException` | 401 | `Unauthorized` | `unauthorised` |
| `ForbiddenException` | 403 | `Forbidden` | `forbidden` |
| `NotFoundException` | 404 | `Not Found` | `not_found` |
| `ConflictException` | 409 | `Conflict` | `conflict` |
| `GoneException` | 410 | `Gone` | `gone` |
| `TooManyRequestsException` | 429 | `Too Many Requests` | `too_many_requests` |
| `InternalServerErrorException` | 500 | `Internal Server Error` | `internal_server_error` |
| `ServiceUnavailableException` | 503 | `Service Unavailable` | `service_unavailable` |

A default message is the status's name as HTTP writes it, with no full stop. A message you pass is used as you wrote it, so a sentence keeps its full stop: `throw new NotFoundException("That post does not exist.")` answers `404 That post does not exist.`.

All of these extend `HttpException`, which in turn extends the native `Error` class.

> **`ValidationException` is intentionally not in this list.** It lives in the Validation module (`voltis/validation`) and is channel-agnostic — it does not extend `HttpException`, carries no `statusCode`, and has no import from `voltis/http`. The HTTP layer's `DefaultExceptionHandler` translates it to a 422 response at the boundary, and other channels (CLI commands) can translate the same exception however their transport requires. See the [Validation module docs](../validation/index.md) for details and the 422 response shape below for the rendered form.

### Raised by the framework

A second family of `HttpException` subclasses is raised by the framework itself when a request violates a protocol-level contract. They are exported from `voltis/http` like the classes above — except where the table names another module, whose HTTP-facing layer owns the class — and dispatch through the same exception pipeline — reference them in handler mappings (`{ exceptions: [PayloadTooLargeException], handler: ... }`) or `instanceof` checks when you want custom reporting or rendering — but you will rarely construct one yourself.

| Class | Status | Code | Raised when |
|---|---|---|---|
| `MalformedBodyException` | 400 | `malformed_body` | A body of an accepted media type cannot be parsed as that format — malformed JSON, XML, or form data, an empty body where a document was expected, or a multipart payload with a broken boundary. See [Requests — body input](./http/request.md#body-input). |
| `MalformedRouteParameterException` | 400 | `malformed_route_parameter` | A matched route's path parameter is not valid percent-encoded UTF-8 — a lone `%`, `%ZZ`, a truncated escape, or an invalid byte sequence. Carries the offending `parameterName`. See [Routing — Parameter Values Are URL-Decoded](./routing.md#parameter-values-are-url-decoded). |
| `UnsafeRouteParameterException` | 400 | `unsafe_route_parameter` | A matched route's path parameter carries an encoded path separator (`%2F` / `%5C`) — rejected by default unless the route opts in with `.allowEncodedSlashes()` — or a control character (`%00`, `%0A`, …), which is always rejected. Carries the offending `parameterName`. See [Routing — Parameter Values Are URL-Decoded](./routing.md#parameter-values-are-url-decoded). |
| `MalformedInputException` | 400 | `malformed_input` | A request's input is past one of the input limits, as its subclass below, or your own code refuses input it cannot accept. |
| `InputLimitExceededException` | 400 | `malformed_input` | A `MalformedInputException` thrown only by an input limit, naming the setting (`limitSetting`) and its value (`limit`): a body or query string past `http.bracketExpansion` (a key nested deeper than `maxDepth`, or more fields than `maxFields`, see [Input expansion](./http/input-expansion.md#when-a-payload-is-too-complex-400-malformed_input)), or a JSON body past `http.jsonBody` (see [The shape of a JSON body](./http/request-size-limits.md#the-shape-of-a-json-body)). The default handler records it at debug level with the setting and its value. |
| `UnsafeInputKeyException` | 400 | `unsafe_input_key` | A body or query string holds a key that could change an object's prototype: an own `__proto__` key, or a `constructor` key holding a `prototype` key. See [Input expansion](./http/input-expansion.md#a-key-that-could-change-a-prototype-400-unsafe_input_key). |
| `UnsupportedMediaTypeException` | 415 | `unsupported_media_type` | The declared `Content-Type` is not one the endpoint consumes — a non-JSON type on `request.validate(...)`, a non-XML type on `request.xml()`, or a missing/non-form type on `request.formData()`. Thrown before the body is read; carries the offending type on its `mediaType` property. |
| `PayloadTooLargeException` | 413 | `payload_too_large` | The request body exceeds the route's effective size limit — enforced on both the declared `Content-Length` and the actual bytes read. See [Request size limits](./http/request-size-limits.md). |
| `NotAcceptableException` | 406 | `not_acceptable` | Content negotiation fails — the route cannot produce any representation the request's `Accept` header allows. See [Content negotiation](./http/content-negotiation.md). |
| `UntrustedHostException` | 400 | `untrusted_host` | The request's effective host is not in the configured trusted-hosts allowlist. See [Trusted hosts](./http/trusted-hosts.md). |
| `ConflictingForwardedHeadersException` | 400 | `conflicting_forwarded_headers` | A request carries both the RFC 7239 `Forwarded` header and legacy `X-Forwarded-*` headers while RFC 7239 mode is enabled. See [Trusted proxies](./http/trusted-proxies.md). |
| `CsrfOriginException` | 403 | `csrf_cross_site_request` | A request that can change something came from another site, a sibling subdomain included. See [CSRF protection](../session/csrf.md#when-a-request-is-refused). |
| `CsrfTokenMismatchException` | 403 | `csrf_token_mismatch` | A request that can change something carried no CSRF token, or one that is not the session's. A form from one of the app's own pages is sent back to its page instead. See [CSRF protection](../session/csrf.md#when-a-request-is-refused). |
| `InvalidSignatureException` | 403 | `invalid_signature` | A request to a signed route carries a missing, invalid or expired signature — raised by the `signed` middleware and by `hasValidSignature()` callers that choose to. See [Signed URLs](./signed-urls.md#protecting-a-route--the-signed-middleware). |
| `InvalidCursorException` | 400 | `invalid_cursor` | The request form of the query builder's `paginate()` was handed a pagination cursor the walk refused — tampered, minted for another query or `scope`, expired with a rotated key, or sent in the wrong direction. Exported from `voltis/pagination`. See [Pagination — Errors](../pagination/errors.md#invalidcursorexception). |

The framework raises each of these with a specific, actionable message (the offending `Content-Type`, the actual byte count, the rejected host, the malformed parameter's name), so the constructor defaults rarely appear on the wire. The `Code` values are the stable contract — API clients and log pipelines can branch on them without parsing message text.

---

## Basic usage

```typescript
import {
    NotFoundException,
    ForbiddenException,
} from "voltis/http";
import { ValidationException } from "voltis/validation";

// Throw with the default message
throw new NotFoundException();

// Throw with a custom message
throw new NotFoundException("Calendar event not found.");

// Throw with validation errors (channel-agnostic — comes from voltis/validation,
// rendered as 422 by the HTTP layer's default exception handler)
throw new ValidationException({
    email: ["required", "must be a valid email address"],
    name:  ["too short"],
});
```

---

## The `code` field

Every exception carries a machine-readable `code` string alongside its HTTP status. This is included in every JSON error response so API clients can branch on error type without parsing the human-readable message:

```json
{
    "code": "not_found",
    "message": "404 Calendar event not found."
}
```

Clients should always prefer `code` over `message` for programmatic error handling. `message` is for humans.

---

## What the client is told

The response's `message`, and the text of the HTML error page, come from the exception's `clientMessage`. It is the exception's message unless you give it a shorter one, which you do when the message is for the server: what failed inside, which setting refused the request, how a proxy is set up. `HttpException` itself and `PayloadTooLargeException` take a `clientMessage` option; the named subclasses, such as `NotFoundException`, take a message and a cause, so a message for the server alone is thrown as an `HttpException`.

```typescript
import { HttpException, HttpStatus } from "voltis/http";

throw new HttpException(HttpStatus.SERVICE_UNAVAILABLE, "ledger_locked", "Ledger 7 is locked by the nightly reconciliation job.", {
    clientMessage: "The ledger is busy. Try again shortly.",
});
```

The client gets `503 The ledger is busy. Try again shortly.`. The message stays on the server, for your own handlers and for the log, where a 5xx is recorded.

The framework does the same with the exceptions whose message describes the server. The CSRF refusals, `UntrustedHostException`, `ConflictingForwardedHeadersException`, and the `PayloadTooLargeException` for a body past the server-wide limit each tell the client only what went wrong with its request: a missing or invalid token, a request from another site, `Untrusted Host`, `Conflicting forwarded headers.`, `The request body is larger than this server accepts.` A handler of your own that renders one of these should render `clientMessage` too.

---

## Controller helper methods

`Controller` provides shorthand methods for the most common exception types. These are the idiomatic way to abort a request from inside a controller action:

```typescript
// Illustrative — PostController's show action, over the Blog module's PostRepository and PostResource
public async show(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const post = await this.posts.withTrashed().with(this.posts.relations.author).find(id);

    if (post === null)
    {
        this.notFound('No post has that id.');
    }

    if (post.deletedAt !== null)
    {
        this.gone('This post was removed.');
    }

    return context.response.json({ data: PostResource.make(post) });
}
```

All helper methods are typed as `never` — TypeScript treats them as control flow terminators, so there is no need for a `return` after calling them and no risk of accidentally continuing execution past an abort. Above, TypeScript knows `post` is not `null` once the `this.notFound()` branch is behind it. `withTrashed()` lets the lookup find a post that was retired, so the action can answer it with a 410 rather than a 404 ([Soft deletes](../database/orm/soft-deletes.md)).

### Available helpers

```typescript
// Illustrative — the Controller helpers' signatures, callable in any Controller subclass:
this.notFound(message?: string): never
this.badRequest(message?: string): never
this.unauthorised(message?: string): never
this.forbidden(message?: string): never
this.conflict(message?: string): never
this.gone(message?: string): never
this.unsupportedMediaType(mediaType?: string, message?: string): never
this.tooManyRequests(retryAfter?: number, message?: string): never
this.serviceUnavailable(retryAfter?: number, message?: string): never
this.validationFailed(errors: Record<string, string[]>, message?: string): never

// Generic abort with any status the HttpStatus constant names:
this.abort(status: HttpStatus, message?: string): never
```

`abort()` is a catch-all for status codes that do not have a dedicated helper. It always produces `code: "http_exception"` in the JSON response body regardless of the status code passed — it is intentionally generic. If the client needs a meaningful machine-readable `code` field, throw the specific exception class directly instead (e.g. `throw new ForbiddenException()` gives `code: "forbidden"`):

```typescript
// Illustrative — inside a controller action
import { HttpStatus } from "voltis/http";

this.abort(HttpStatus.NOT_ACCEPTABLE, "Only JSON responses are available.");
// → { "code": "http_exception", "message": "406 Only JSON responses are available." }
```

---

## Special exception types

### ValidationException

`ValidationException` lives in `voltis/validation` (NOT `voltis/http`) and is channel-agnostic — it carries no `statusCode` of its own. It exists outside the HTTP exception hierarchy so non-HTTP code (CLI commands, internal services) can throw and catch it without dragging in HTTP semantics. The HTTP layer's `DefaultExceptionHandler` translates it to the 422 response shape shown below at the boundary, or, for a form a browser submitted on a route with a session, to [a redirect back to the form](./exception-handling.md#a-failed-form-validation-is-redirected-back); other channels translate it however their transport requires.

`ValidationException` carries an `errors` payload — a map of field names to arrays of validation messages. The framework's HTTP handler includes this payload in the JSON response body under the `errors` key:

```typescript
throw new ValidationException({
    email: ["required", "must be a valid email address"],
    name:  ["must be at least 3 characters"],
});
```

```json
{
    "code": "validation_failed",
    "message": "422 The given data was invalid.",
    "errors": {
        "email": ["required", "must be a valid email address"],
        "name":  ["must be at least 3 characters"]
    }
}
```

Via the controller helper:

```typescript
this.validationFailed({
    email: ["required"],
});
```

### TooManyRequestsException

Accepts an optional `retryAfter` value (in seconds). When provided, the framework automatically sets the `Retry-After` header on the response so API clients know when to retry:

```typescript
// With Retry-After header
throw new TooManyRequestsException(60);

// Without Retry-After header
throw new TooManyRequestsException(null);

// Via controller helper
this.tooManyRequests(60, "You have exceeded the rate limit.");
```

### ServiceUnavailableException

Works the same way as `TooManyRequestsException` — accepts an optional `retryAfter` for scheduled maintenance windows:

```typescript
throw new ServiceUnavailableException(300, "Under maintenance. Back in 5 minutes.");

// Via controller helper
this.serviceUnavailable(300);
```

### UnsupportedMediaTypeException

Carries the offending media type (lower-cased, parameters stripped) on its `mediaType` property — `null` means the request declared no `Content-Type` at all on a path that requires one. The framework raises this itself from the body-parsing Content-Type guards, but the helper is there for controllers doing their own body decoding:

```typescript
throw new UnsupportedMediaTypeException("text/csv", "This endpoint only accepts JSON.");

// Via controller helper
this.unsupportedMediaType("text/csv", "This endpoint only accepts JSON.");
```

The `415` vs `400` split is deliberate: `415` means "fix your `Content-Type` header" (the body is never read), while a `MalformedBodyException` `400` means "the type was fine — fix your payload".

---

## Error cause chaining

All exception constructors accept an optional `options.cause` for wrapping a lower-level error. This is the standard JavaScript error cause pattern and it is preserved in the framework's error log output so you never lose the original failure context:

```typescript
try
{
    await this.database.query("SELECT ...");
}
catch (dbError)
{
    throw new InternalServerErrorException(
        "Failed to load calendar events.",
        { cause: dbError }
    );
}
```

When this exception is logged by the framework, both the wrapping exception and the original `dbError`, each with its own fields and stack trace, appear in the log:

```
ERROR  Unhandled exception on GET /calendar/events
  context={ method="GET", url="/calendar/events", statusCode=500 }
InternalServerErrorException: Failed to load calendar events.
    properties={ statusCode=500, … }
    at index (modules/Calendar/Interface/Controllers/CalendarController.ts:24)
    Caused by:
      Error: connect ECONNREFUSED 127.0.0.1:5432
        properties={ code="ECONNREFUSED", errno=-61, syscall="connect" }
        at connect (node:net:1)
```

Without `cause`, the database error would vanish the moment you re-throw. With `cause`, the full origin is always available during incident investigation.

This works for any exception, not just 5xx. If a controller throws a `NotFoundException` wrapping a cache miss, the cache miss is preserved on the chain even though 4xx exceptions are not logged by default:

```typescript
throw new NotFoundException("User not found.", { cause: cacheMissError });
```

The cause is accessible on the exception object at `exception.cause` if your own exception handler needs to inspect it.

---

## Domain and application exceptions

Not every exception your application throws is an HTTP error. Voltis provides two base classes from `voltis/exceptions` for this: `DomainException` (business rule violations — `InsufficientStockException`, etc.) and `AppException` (application coordination failures — `OrderAlreadyProcessedException`, etc.). Neither imports from `voltis/http`. They live in `Domain/Exceptions/` and `Application/Exceptions/` respectively, and get translated to HTTP responses at the interface boundary by a `ControllerExceptionHandler` or `HttpExceptionHandler`. Because all domain exceptions share a common base, a single `{ exceptions: [DomainException], handler: ... }` entry on `bootstrap/HttpKernel.ts` catches the whole family via prototype-chain dispatch. One that no handler translates meets the framework default, which answers it with a generic 500 and logs it as an error.

A logged exception is written with every field it holds, so a field you add to carry what the exception was about (an order id, a status) reaches the log beside its message. Keep a field that holds a secret or personal data out of the log with `ErrorLogDetails.leaveOut()` in the exception's constructor ([Keeping a field out of the log](../logging/formatters.md#keeping-a-field-out-of-the-log)).

See the full guide: [Domain and Application Exceptions](./domain-exceptions.md)

---

## Throwing from outside controllers

The framework catches every error that escapes to the kernel boundary from the code the request awaits: a middleware, a route handler, a controller, and whatever they call and await in turn. The HTTP exception classes belong to the interface layer — middleware, route handlers and controllers — while the layers beneath keep to errors of their own, which reach the same boundary:

```typescript
// Illustrative — inside a middleware
public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
{
    const tenantSlug = context.request.header('X-Tenant');

    if (tenantSlug === null)
    {
        throw new BadRequestException('The X-Tenant header is required.');
    }

    return next();
}

// Illustrative — inside an application handler, with no voltis/http import:
// findOrFail() throws EntityNotFoundError when no order has the id
public async handle(action: CancelOrderAction): Promise<string>
{
    const order = await this.orders.findOrFail(action.orderId);

    order.cancel();
    this.orders.stage(order);
    await this.commit();

    return order.getId();
}
```

- **A repository's `findOrFail()` throws `EntityNotFoundError`** when no row has the key, which the default handler answers with a 404; a commit whose save meets a row deleted since the load — or, on a table with the `versionColumn` option, saved by someone else — throws `StaleEntityError`, answered with a 409 ([Exception handling — Database errors](./exception-handling.md#database-errors--404-and-409)).
- **A business failure is an `AppException` or a `DomainException`** of the module's own, mapped to a status at the interface boundary ([Domain and Application Exceptions](./domain-exceptions.md)).

---

## What the framework does with an exception

When an exception escapes to the HTTP kernel:

1. `context.response` is **reset** — any partial state written before the throw is discarded.
2. The exception is **reported** (logged at ERROR level) if it is answered with a 5xx — a 5xx `HttpException`, or any error the default handler has no status for, which it answers with a 500. 4xx exceptions are not logged — they are client errors, not framework bugs — and neither are the channel-agnostic errors the default handler answers with a 4xx: `ValidationException`, `InvalidHttpDateError`, `RecordNotFoundError` and `StaleEntityError`. The one exception is a refusal whose reason the client is not told: the CSRF refusals, `UntrustedHostException` and `ConflictingForwardedHeadersException` are each recorded at debug level, with what the request sent, so a wrong `app.url`, proxy or trusted-hosts setting can be found ([Exception handling — Logging behaviour](./exception-handling.md#logging-behaviour)).
3. The exception is **rendered** — converted to an error response with the appropriate status code, `code`, and the exception's `clientMessage` ([What the client is told](#what-the-client-is-told)): JSON for an API client, an HTML error page for a browser.
4. CORS headers are **reapplied** if CORS is configured — so CORS headers are never missing on error responses.

See [Exception Handling](./exception-handling.md) for how to customise rendering for a specific controller.

---

## Response envelope

Every JSON error response the framework's default handler renders shares the same envelope:

```json
{ "code": "string", "message": "string" }
```

For `ValidationException`, an additional `errors` key is included:

```json
{ "code": "validation_failed", "message": "422 The given data was invalid.", "errors": { ... } }
```

The `message` field is always prefixed with the HTTP status code: `"404 Not Found"`. This makes the message directly useful in logs and developer tools without a separate status lookup.

---

## Imports reference

```typescript
import {
    HttpException,
    BadRequestException,
    UnauthorisedException,
    ForbiddenException,
    NotFoundException,
    ConflictException,
    GoneException,
    TooManyRequestsException,
    UnsupportedMediaTypeException,
    InternalServerErrorException,
    ServiceUnavailableException,
} from "voltis/http";

// ValidationException is channel-agnostic and lives in the Validation module:
import { ValidationException } from "voltis/validation";
```

---

## Related

- [Exception Handling](./exception-handling.md) — per-controller handler, the full exception flow, and customising error rendering.
- [Controllers](./controllers.md) — controller actions, helper methods, and the response contract.
- [Middleware](./middleware.md) — throwing from middleware.
- [Domain and Application Exceptions](./domain-exceptions.md) — the errors the layers beneath the controller throw, and mapping them to a status.
- [Exception Handling — Database errors](./exception-handling.md#database-errors--404-and-409) — the default 404 and 409 for the database module's errors, and taking them over.
