# Domain and Application Exceptions

Not every exception your application throws is an HTTP error. The HTTP exception classes (`NotFoundException`, `ValidationException`, etc.) express the HTTP *response* contract — they belong at the interface layer. Domain and application exceptions express that something went wrong in your *business logic*. They belong deeper in the stack, and they know nothing about HTTP.

Voltis provides two base classes in `voltis/exceptions` for this purpose:

| Class | Layer | Use for |
|---|---|---|
| `DomainException` | `Domain/Exceptions/` | Business rule violations, invariant failures, aggregate state guards |
| `AppException` | `Application/Exceptions/` | Coordination failures, command dispatch errors, use-case pre-condition violations |

---

## The core principle: no HTTP knowledge in the domain or application layer

> **`Domain/` and `Application/` must never import from `voltis/http`.** No status codes. No `NotFoundException`. No `ValidationException`. Nothing HTTP.

Domain and application exceptions are plain TypeScript classes that extend `DomainException` or `AppException`. They describe *what went wrong in business terms* — not how to express it over HTTP. The decision of which HTTP status code to use, what JSON shape to return, and how to log the error all happen at the `Interface/` layer, written by you in a `ControllerExceptionHandler` or `HttpExceptionHandler`.

This keeps your domain logic portable, testable, and free of framework coupling. A domain service that throws `InsufficientStockException` is just as valid in a CLI command, a background job, or an HTTP controller — it never needs to know which channel it's running in.

---

## Domain exceptions

A domain exception signals a business rule violation. Extend `DomainException` from `voltis/exceptions`:

```
modules/Shop/
  Domain/
    Exceptions/
      InsufficientStockException.ts
```

```typescript
// modules/Shop/Domain/Exceptions/InsufficientStockException.ts

import { DomainException } from 'voltis/exceptions';

export class InsufficientStockException extends DomainException
{
    public readonly productId: string;
    public readonly requested: number;
    public readonly available: number;

    public constructor(
        productId: string,
        requested: number,
        available: number,
        options?: { cause?: unknown }
    )
    {
        super(
            `Product '${productId}' has only ${available} unit(s) in stock; ${requested} requested.`,
            options
        );
        this.name = "InsufficientStockException";
        this.productId = productId;
        this.requested = requested;
        this.available = available;
    }
}
```

Throw it from your domain logic. No `voltis/http` import anywhere in the domain layer:

```typescript
// modules/Shop/Domain/Services/StockAllocationService.ts

public allocate(productId: string, quantity: number): void
{
    const stock = this.stockRepository.findByProductId(productId);

    if (stock.available < quantity)
    {
        throw new InsufficientStockException(productId, quantity, stock.available);
    }

    stock.reserve(quantity);
}
```

The domain service has no idea this exception will eventually become a `422 Unprocessable Entity`. That mapping is someone else's job — the interface layer.

### Wrapping infrastructure errors with cause

When a domain service catches a low-level infrastructure failure and needs to re-throw as a domain exception, use the standard `{ cause }` option so the original error is never silently lost:

```typescript
public async allocate(productId: string, quantity: number): Promise<void>
{
    let stock;

    try
    {
        stock = await this.stockRepository.findByProductId(productId);
    }
    catch (repositoryError)
    {
        throw new InsufficientStockException(productId, quantity, 0, { cause: repositoryError });
    }

    if (stock.available < quantity)
    {
        throw new InsufficientStockException(productId, quantity, stock.available);
    }

    stock.reserve(quantity);
}
```

See [Error cause chaining](./exceptions.md#error-cause-chaining) for how `cause` appears in log output.

---

## Application exceptions

Application exceptions signal coordination failures at the application layer. Extend `AppException` from `voltis/exceptions`:

```
modules/Shop/
  Application/
    Exceptions/
      OrderAlreadyProcessedException.ts
```

```typescript
// modules/Shop/Application/Exceptions/OrderAlreadyProcessedException.ts

import { AppException } from 'voltis/exceptions';

export class OrderAlreadyProcessedException extends AppException
{
    public readonly orderId: string;

    public constructor(orderId: string, options?: { cause?: unknown })
    {
        super(`Order '${orderId}' has already been processed and cannot be modified.`, options);
        this.name = "OrderAlreadyProcessedException";
        this.orderId = orderId;
    }
}
```

---

## Translating to HTTP — the handler's job

Domain and application exceptions do not produce HTTP responses on their own. **The handler is the translation layer.** It lives in `Interface/` and is the only place that knows about HTTP.

Two choices:

### Per-controller handler

A `ControllerExceptionHandler` intercepts exceptions for a specific controller. Specific exception types are matched with `instanceof`, and the handler decides the HTTP status, response shape, and log level:

```typescript
// modules/Shop/Interface/Controllers/Exceptions/ShopControllerExceptionHandler.ts

import type { Context, HttpResponse } from 'voltis/http';
import { ControllerExceptionHandler, ExceptionReport } from 'voltis/http';
import { InsufficientStockException } from '@modules/Shop/Domain/Exceptions/InsufficientStockException';
import { OrderAlreadyProcessedException } from '@modules/Shop/Application/Exceptions/OrderAlreadyProcessedException';

export class ShopControllerExceptionHandler extends ControllerExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.warn(
            error instanceof Error ? error.message : "Shop domain error.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof InsufficientStockException)
        {
            return context.response.json(
                {
                    code: "insufficient_stock",
                    message: error.message,
                    productId: error.productId,
                    available: error.available,
                },
                422
            );
        }

        if (error instanceof OrderAlreadyProcessedException)
        {
            return context.response.json(
                {
                    code: "order_already_processed",
                    message: error.message,
                    orderId: error.orderId,
                },
                409
            );
        }

        // Not our exception — let it fall through to the next layer.
        return null;
    }
}
```

Attach it to the controller:

```typescript
export class ShopControllerDefinition extends Controller
{
    protected static override exceptionHandler = ShopControllerExceptionHandler;

    // ...
}
```

### Global handler

Declare an `HttpExceptionHandler` on `bootstrap/HttpKernel.ts` for mappings that apply across multiple controllers:

```typescript
import type { ExceptionHandlerMapping } from 'voltis/http';
import { HttpKernelDefinition } from 'voltis/http';
import { InsufficientStockException } from '@modules/Shop/Domain/Exceptions/InsufficientStockException';
import { ShopDomainExceptionHandler } from '@modules/Shop/Interface/Exceptions/ShopDomainExceptionHandler';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        { exceptions: [InsufficientStockException], handler: ShopDomainExceptionHandler },
    ];
}
```

---

## Catch-all handlers — covering the whole family

Because all domain exceptions extend `DomainException` (and all application exceptions extend `AppException`), you can register a single catch-all handler that covers every subclass in the family — today's and any you add in the future.

This works because the dispatcher walks the thrown exception's prototype chain looking for the closest registered ancestor. If `InsufficientStockException` has its own specific handler, that wins. Everything else that extends `DomainException` but has no specific handler flows to the catch-all.

### Reporting-only catch-all (the most common shape)

The typical use case is an audit trail — log every unhandled domain exception, but let the framework default render the 500 response shape. Override only `report()`, leave `render()` as the default no-op:

```typescript
// shared/Interface/Exceptions/DomainExceptionAuditHandler.ts

import type { Context } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';
import { DomainException } from 'voltis/exceptions';

export class DomainExceptionAuditHandler extends HttpExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        if (error instanceof DomainException)
        {
            return ExceptionReport.warn(
                `Unhandled domain exception: ${error.message}`,
                { error: error.message, name: error.name }
            );
        }

        return ExceptionReport.error(
            error instanceof Error ? error.message : String(error)
        );
    }

    // No render() override — falls through to the framework default (500).
}
```

### How specific handlers and the catch-all compose

Specific handlers and the catch-all work together cleanly. The closest registered ancestor always wins, so specific entries preempt the catch-all automatically regardless of registration order:

```typescript
// bootstrap/HttpKernel.ts

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        // Specific — shapes the response for a known exception.
        // Wins over the DomainException catch-all below when
        // InsufficientStockException is thrown.
        { exceptions: [InsufficientStockException], handler: ShopDomainExceptionHandler },

        // Catch-all — sees every DomainException that no specific handler claimed.
        // New domain exceptions added in future modules flow here automatically.
        { exceptions: [DomainException], handler: DomainExceptionAuditHandler },

        // Application-layer catch-all — same pattern for AppException.
        { exceptions: [AppException], handler: AppExceptionAuditHandler },
    ];
}
```

What happens for each exception type:

| Thrown exception | Extends | Handler used | Why |
|---|---|---|---|
| `InsufficientStockException` | `DomainException` | `ShopDomainExceptionHandler` | Specific match wins — closer ancestor |
| `OrderAlreadyProcessedException` | `AppException` | `AppExceptionAuditHandler` | No specific handler; walks chain to `AppException` catch-all |
| `SomeNewDomainException` | `DomainException` | `DomainExceptionAuditHandler` | No specific handler; walks chain to `DomainException` catch-all |
| Unregistered plain `Error` | `Error` | Framework default (500) | No userland handler matches |

The catch-all is a safety net for your domain layer, not a substitute for specific handlers. Add specific handlers when you want a precise HTTP response shape. Use the catch-all to ensure nothing from your domain layer silently falls through to a generic 500 without a log entry.

---

## If nothing handles a domain exception

If a domain or application exception escapes without being claimed by any userland handler, the framework default renders a `500 Internal Server Error` and logs it at `ERROR` level. This is intentional — an unhandled domain exception is a programming mistake (a missing mapping), not a normal client error.

---

## Related

- [Exceptions](./exceptions.md) — HTTP exception classes and controller helper methods.
- [Exception Handling](./exception-handling.md) — per-controller and global exception handlers, `ExceptionReport`, and the full exception flow.
