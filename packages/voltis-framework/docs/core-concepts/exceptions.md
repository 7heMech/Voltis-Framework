# Exceptions

Voltis provides a set of typed HTTP exception classes that you can throw from anywhere inside the request lifecycle — controllers, services, middleware, or application handlers. When an exception is thrown, the framework catches it and converts it into the appropriate JSON HTTP response automatically.

---

## Why throw instead of returning a response?

Throwing an exception is cleaner than constructing an error response manually, especially when the error originates deep inside a service or domain layer that has no access to `context.response`.

```typescript
// Without exceptions — the service has to know about HTTP
public async show(context: Context): Promise<HttpResponse>
{
    const event = await this.calendarService.findEvent(context.request.params.id);

    if (event === null)
    {
        return context.response.json({ code: "not_found", message: "404 Not Found." }, 404);
    }

    return context.response.json(event);
}

// With exceptions — throw from anywhere, the framework handles the rest
public async show(context: Context): Promise<HttpResponse>
{
    const event = await this.calendarService.findEvent(context.request.params.id);
    return context.response.json(event);
}

// Inside CalendarService:
public async findEvent(id: string): Promise<CalendarEvent>
{
    const event = await this.repository.findById(id);

    if (event === null)
    {
        throw new NotFoundException(`Event ${id} does not exist.`);
    }

    return event;
}
```

The exception propagates up the call stack and is handled by the framework — no HTTP knowledge needed inside the service.

---

## Available exception classes

All exception classes are imported from `voltis/http`.

| Class | Status | Default message | Code |
|---|---|---|---|
| `BadRequestException` | 400 | `Bad Request.` | `bad_request` |
| `UnauthorisedException` | 401 | `Unauthorized.` | `unauthorised` |
| `ForbiddenException` | 403 | `Forbidden.` | `forbidden` |
| `NotFoundException` | 404 | `Not Found.` | `not_found` |
| `ConflictException` | 409 | `Conflict.` | `conflict` |
| `GoneException` | 410 | `Gone.` | `gone` |
| `TooManyRequestsException` | 429 | `Too Many Requests.` | `too_many_requests` |
| `InternalServerErrorException` | 500 | `Internal Server Error.` | `internal_server_error` |
| `ServiceUnavailableException` | 503 | `Service Unavailable.` | `service_unavailable` |

All of these extend `HttpException`, which in turn extends the native `Error` class.

> **`ValidationException` is intentionally not in this list.** It lives in the Validation module (`voltis/validation`) and is channel-agnostic — it does not extend `HttpException`, carries no `statusCode`, and has no import from `voltis/http`. The HTTP layer's `DefaultExceptionHandler` translates it to a 422 response at the boundary, and other channels (CLI commands, queued jobs) can translate the same exception however their transport requires. See the [Validation module docs](../validation/index.md) for details and the 422 response shape below for the rendered form.

### Raised by the framework

A second family of `HttpException` subclasses is raised by the framework itself when a request violates a protocol-level contract. They are exported from `voltis/http` like the classes above — except where the table names another module, whose HTTP-facing layer owns the class — and dispatch through the same exception pipeline — reference them in handler mappings (`{ exceptions: [PayloadTooLargeException], handler: ... }`) or `instanceof` checks when you want custom reporting or rendering — but you will rarely construct one yourself.

| Class | Status | Code | Raised when |
|---|---|---|---|
| `MalformedBodyException` | 400 | `malformed_body` | A body of an accepted media type cannot be parsed as that format — malformed JSON, XML, or form data, an empty body where a document was expected, or a multipart payload with a broken boundary. See [Requests — body input](./http/request.md#body-input). |
| `MalformedRouteParameterException` | 400 | `malformed_route_parameter` | A matched route's path parameter is not valid percent-encoded UTF-8 — a lone `%`, `%ZZ`, a truncated escape, or an invalid byte sequence. Carries the offending `parameterName`. See [Routing — Parameter Values Are URL-Decoded](./routing.md#parameter-values-are-url-decoded). |
| `UnsafeRouteParameterException` | 400 | `unsafe_route_parameter` | A matched route's path parameter carries an encoded path separator (`%2F` / `%5C`) — rejected by default unless the route opts in with `.allowEncodedSlashes()` — or a control character (`%00`, `%0A`, …), which is always rejected. Carries the offending `parameterName`. See [Routing — Parameter Values Are URL-Decoded](./routing.md#parameter-values-are-url-decoded). |
| `UnsupportedMediaTypeException` | 415 | `unsupported_media_type` | The declared `Content-Type` is not one the endpoint consumes — a non-JSON type on `request.validate(...)`, a non-XML type on `request.xml()`, or a missing/non-form type on `request.formData()`. Thrown before the body is read; carries the offending type on its `mediaType` property. |
| `PayloadTooLargeException` | 413 | `payload_too_large` | The request body exceeds the route's effective size limit — enforced on both the declared `Content-Length` and the actual bytes read. See [Request size limits](./http/request-size-limits.md). |
| `NotAcceptableException` | 406 | `not_acceptable` | Content negotiation fails — the route cannot produce any representation the request's `Accept` header allows. See [Content negotiation](./http/content-negotiation.md). |
| `UntrustedHostException` | 400 | `untrusted_host` | The request's effective host is not in the configured trusted-hosts allowlist. See [Trusted hosts](./http/trusted-hosts.md). |
| `ConflictingForwardedHeadersException` | 400 | `conflicting_forwarded_headers` | A request carries both the RFC 7239 `Forwarded` header and legacy `X-Forwarded-*` headers while RFC 7239 mode is enabled. See [Trusted proxies](./http/trusted-proxies.md). |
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

## Controller helper methods

`Controller` provides shorthand methods for the most common exception types. These are the idiomatic way to abort a request from inside a controller action:

```typescript
import { Context, Controller, HttpResponse, bindController } from "voltis/http";

export class CalendarControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        const event = await this.service.find(context.request.params.id);

        if (event === null)
        {
            this.notFound("Calendar event not found.");
        }

        return context.response.json(event);
    }

    public async destroy(context: Context): Promise<HttpResponse>
    {
        if (!context.user.isAdmin())
        {
            this.forbidden("Only administrators can delete events.");
        }

        await this.service.delete(context.request.params.id);
        return context.response.empty();
    }
}
```

All helper methods are typed as `never` — TypeScript treats them as control flow terminators, so there is no need for a `return` after calling them and no risk of accidentally continuing execution past an abort.

### Available helpers

```typescript
// In any Controller subclass:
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

// Generic abort with any status code:
this.abort(status: HttpStatus, message?: string): never
```

`abort()` is a catch-all for status codes that do not have a dedicated helper. It always produces `code: "http_exception"` in the JSON response body regardless of the status code passed — it is intentionally generic. If the client needs a meaningful machine-readable `code` field, throw the specific exception class directly instead (e.g. `throw new ForbiddenException()` gives `code: "forbidden"`):

```typescript
import { HttpStatus } from "voltis/http";

this.abort(HttpStatus.PAYMENT_REQUIRED, "Please subscribe to continue.");
// → { "code": "http_exception", "message": "402 Please subscribe to continue." }
```

---

## Special exception types

### ValidationException

`ValidationException` lives in `voltis/validation` (NOT `voltis/http`) and is channel-agnostic — it carries no `statusCode` of its own. It exists outside the HTTP exception hierarchy so non-HTTP code (CLI commands, queued jobs, internal services) can throw and catch it without dragging in HTTP semantics. The HTTP layer's `DefaultExceptionHandler` translates it to the 422 response shape shown below at the boundary; other channels translate it however their transport requires.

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

When this exception is logged by the framework, both the wrapping message and the original `dbError` (including its stack trace) appear in the log context:

```
ERROR  Unhandled exception on GET /calendar/events
  error="Failed to load calendar events."
  cause=Error: ECONNREFUSED — database connection refused
  stack="InternalServerErrorException: Failed to load calendar events. ..."
```

Without `cause`, the database error would vanish the moment you re-throw. With `cause`, the full origin is always available during incident investigation.

This works for any exception, not just 5xx. If a service throws a `NotFoundException` wrapping a cache miss, the cache miss is preserved on the chain even though 4xx exceptions are not logged by default:

```typescript
throw new NotFoundException("User not found.", { cause: cacheMissError });
```

The cause is accessible on the exception object at `exception.cause` if your own exception handler needs to inspect it.

---

## Domain and application exceptions

Not every exception your application throws is an HTTP error. Voltis provides two base classes from `voltis/exceptions` for this: `DomainException` (business rule violations — `InsufficientStockException`, etc.) and `AppException` (application coordination failures — `OrderAlreadyProcessedException`, etc.). Neither imports from `voltis/http`. They live in `Domain/Exceptions/` and `Application/Exceptions/` respectively, and get translated to HTTP responses at the interface boundary by a `ControllerExceptionHandler` or `HttpExceptionHandler`. Because all domain exceptions share a common base, a single `{ exceptions: [DomainException], handler: ... }` entry on `bootstrap/HttpKernel.ts` catches the whole family via prototype-chain dispatch.

See the full guide: [Domain and Application Exceptions](./domain-exceptions.md)

---

## Throwing from outside controllers

Exceptions can be thrown from anywhere inside the request lifecycle — middleware, application services, domain services, repository implementations. The framework catches everything that escapes to the kernel boundary.

```typescript
// Inside a middleware
public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
{
    const token = context.request.headers.get("Authorization");

    if (token === null)
    {
        throw new UnauthorisedException("No token provided.");
    }

    return next();
}

// Inside a service class
public async getEvent(id: string): Promise<CalendarEvent>
{
    const event = await this.repository.findById(id);

    if (event === null)
    {
        throw new NotFoundException(`Event ${id} not found.`);
    }

    return event;
}
```

---

## What the framework does with an exception

When an exception escapes to the HTTP kernel:

1. `context.response` is **reset** — any partial state written before the throw is discarded.
2. The exception is **reported** (logged at ERROR level) if the status code is 5xx. 4xx exceptions are not logged — they are client errors, not framework bugs.
3. The exception is **rendered** — converted to a JSON response with the appropriate status code, `code`, and `message`.
4. CORS headers are **reapplied** if CORS is configured — so CORS headers are never missing on error responses.

See [Exception Handling](./exception-handling.md) for how to customise rendering for a specific controller.

---

## Response envelope

All exception responses share the same JSON envelope:

```json
{ "code": "string", "message": "string" }
```

For `ValidationException`, an additional `errors` key is included:

```json
{ "code": "validation_failed", "message": "422 The given data was invalid.", "errors": { ... } }
```

The `message` field is always prefixed with the HTTP status code: `"404 Not Found."`. This makes the message directly useful in logs and developer tools without a separate status lookup.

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
