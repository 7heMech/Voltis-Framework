# Exception Handling

Voltis has a two-layer exception handling model: a **per-controller handler** that gets first chance to respond to an exception, and a **framework-level default handler** that runs if the controller handler does not intercept it.

For most applications you do not need to implement either — the framework default produces sensible JSON responses for all exception types out of the box. Per-controller handlers are for situations where a domain module needs to shape its error responses differently from the defaults.

---

## The exception flow

When an exception escapes a controller action (or any code called from it):

1. **Per-controller handler** — if the controller declares one, `handler.render(error, context)` is called first. If it returns a response, that response is used and the flow stops. If it returns `null`, the exception bubbles to the next layer.
2. **Framework default handler** (`DefaultExceptionHandler`) — catches everything that was not handled by the controller layer. Produces a JSON response, logs 5xx errors to the HTTP channel, and sets any required headers (`Retry-After`, `Allow`).
3. **Safety net** — if the handler itself throws (a bug in your handler code), the kernel catches that too and returns a plain `500 Internal Server Error` JSON response. The request never hangs.

```
throw NotFoundException("…")
        │
        ▼
ControllerExceptionHandler.render()  ← returns HttpResponse  → response sent
        │
        │ returns null (or no handler declared)
        ▼
DefaultExceptionHandler.render()     ← produces JSON response → response sent
        │
        │ (if render() itself throws)
        ▼
Safety net                           ← 500 JSON response
```

---

## The default framework handler

You do not need to configure anything. `DefaultExceptionHandler` is built into the kernel and handles all exceptions out of the box.

### JSON response envelope

Every exception becomes a JSON response with a `code` and a `message`. The message is always prefixed with the HTTP status code:

```json
{ "code": "not_found", "message": "404 Not Found." }
```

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

### Retry-After header

`TooManyRequestsException` and `ServiceUnavailableException` both support a `retryAfter` value. When provided, the handler automatically sets the `Retry-After` header:

```typescript
throw new TooManyRequestsException(60);  // Retry-After: 60
throw new ServiceUnavailableException(300);  // Retry-After: 300
```

### 404 and 405 routing outcomes

Routes that do not match also produce JSON responses through the same handler:

| Outcome | Status | Body |
|---|---|---|
| Path not registered | 404 | `{ "code": "not_found", "message": "404 Not Found" }` |
| Path registered but wrong method | 405 | `{ "code": "method_not_allowed", "message": "405 Method Not Allowed" }` + `Allow` header |

### Logging behaviour

Only **5xx** exceptions are logged. 4xx exceptions are client errors — they are rendered silently without generating a log entry.

When a 5xx exception is logged, the framework writes to the `HTTP` channel at `ERROR` level with full request context:

```
ERROR  Unhandled exception on POST /api/orders
  method="POST"
  url="/api/orders"
  statusCode=500
  error="Failed to process payment."
  stack="InternalServerErrorException: Failed to process payment. ..."
  cause=Error: payment gateway timeout
```

The `error` field is the exception's message string. The `cause` field is included when the exception was constructed with `{ cause: originalError }` — see [Error cause chaining](./exceptions.md#error-cause-chaining).

---

## Per-controller exception handlers

A `ControllerExceptionHandler` gives a single controller (and its subclasses) first chance to render an exception before the framework default runs.

Use one when:

- A module needs a domain-specific error shape different from the default `{ code, message }` envelope.
- A controller needs to enrich error responses with context only available at the controller level.
- You want different 404 shapes for different resources.

### Creating a handler

Extend `ControllerExceptionHandler` from `voltis/http` and implement `render()`. Return a response to handle the exception, or `null` to pass it through to the framework default:

```typescript
// modules/Calendar/Interface/Controllers/Exceptions/CalendarControllerExceptionHandler.ts

import { Context, ControllerExceptionHandler, HttpResponse, NotFoundException } from "voltis/http";

export class CalendarControllerExceptionHandler extends ControllerExceptionHandler
{
    public async render(error: unknown, context: Context): Promise<HttpResponse | null>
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

        // Return null to let the framework default handle everything else.
        return null;
    }
}
```

- **Return `HttpResponse`** — exception is handled, this response is sent to the client. The framework default handler does **not** run — including its logger. If you intercept a 5xx exception and return a response, no automatic log entry is written. Log it yourself if you need it.
- **Return `null`** — exception is not handled here, falls through to the framework default, which renders the response and logs 5xx exceptions automatically.

The example above only intercepts `NotFoundException` (a 4xx), which the framework default does not log anyway. For everything else it returns `null`, so the default handler still runs and logs any 5xx exceptions as normal.

### Attaching the handler to a controller

Declare `protected static exceptionHandler` on your controller's definition class:

```typescript
// modules/Calendar/Interface/Controllers/CalendarController.ts

import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { CalendarControllerExceptionHandler } from "./Exceptions/CalendarControllerExceptionHandler";

export class CalendarControllerDefinition extends Controller
{
    protected static override exceptionHandler = CalendarControllerExceptionHandler;

    public async show(context: Context): Promise<HttpResponse>
    {
        const event = await this.service.findEvent(context.request.params.id);
        return context.response.json(event);
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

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

    public async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof NotFoundException)
        {
            await this.errorReporter.report(error);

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
public async render(error: unknown, context: Context): Promise<HttpResponse | null>
{
    if (error instanceof NotFoundException)
    {
        return context.response.json({ type: "calendar_not_found" }, 404);
    }

    if (error instanceof Error)
    {
        // Generic runtime error from this controller — render a domain-specific 500
        await this.notifier.alert(error);
        return context.response.json({ type: "calendar_error" }, 500);
    }

    return null;
}
```

Returning a response for a 5xx error means the framework default's logger **does not run** for that exception — if you want logging you must do it yourself inside the handler.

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

```
modules/Calendar/Interface/Controllers/
  CalendarController.ts
  Exceptions/
    CalendarControllerExceptionHandler.ts
```

The naming convention is `<Name>ControllerExceptionHandler` — matching the controller name and adding the `ControllerExceptionHandler` suffix. This makes the handler easy to find from the controller file name.

Because handler files live inside `modules/`, the AST scanner includes them at build time and they are auto-discoverable by the DI container — no manual registration required.

---

## `render()` is async

`render()` returns `Promise<HttpResponse | null>`. This means your handler can perform asynchronous work before responding — database lookups, external API calls, cache reads — without any extra ceremony:

```typescript
public async render(error: unknown, context: Context): Promise<HttpResponse | null>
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
---

## Full example

```typescript
// modules/Calendar/Interface/Controllers/Exceptions/CalendarControllerExceptionHandler.ts

import {
    Context,
    ControllerExceptionHandler,
    HttpResponse,
    NotFoundException,
    ValidationException,
} from "voltis/http";
import { CalendarErrorReporter } from "@modules/Calendar/Infrastructure/Services/CalendarErrorReporter";

export class CalendarControllerExceptionHandler extends ControllerExceptionHandler
{
    public constructor(
        private readonly errorReporter: CalendarErrorReporter
    )
    {
        super();
    }

    public async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof NotFoundException)
        {
            return context.response.json(
                {
                    code: "calendar_event_not_found",
                    message: error.message,
                },
                404
            );
        }

        if (error instanceof ValidationException)
        {
            return context.response.json(
                {
                    code: "calendar_validation_failed",
                    message: error.message,
                    fields: error.errors,
                },
                422
            );
        }

        // Unexpected error in the Calendar module — report it, then let the
        // framework default render the 500 response.
        if (error instanceof Error)
        {
            await this.errorReporter.report(error, context.request);
        }

        return null;
    }
}
```

```typescript
// modules/Calendar/Interface/Controllers/CalendarController.ts

import { Context, Controller, HttpResponse, bindController } from "voltis/http";
import { CalendarControllerExceptionHandler } from "./Exceptions/CalendarControllerExceptionHandler";
import { CalendarService } from "@modules/Calendar/Application/CalendarService";

export class CalendarControllerDefinition extends Controller
{
    protected static override exceptionHandler = CalendarControllerExceptionHandler;

    public constructor(
        private readonly calendarService: CalendarService
    )
    {
        super();
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        const event = await this.calendarService.findEvent(context.request.params.id);
        return context.response.json(event);
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const data = await context.request.json();
        const event = await this.calendarService.createEvent(data);
        return context.response.json(event, 201);
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

---

## Related

- [Exceptions](./exceptions.md) — the full list of throwable exception classes and controller helper methods.
- [Controllers](./controllers.md) — controller actions, DI, and the response contract.
- [Middleware](./middleware.md) — throwing from middleware.
