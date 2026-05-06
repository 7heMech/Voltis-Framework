# Domain and Application Exceptions

Not every exception your application throws is an HTTP error. The HTTP exception classes (`NotFoundException`, `ValidationException`, etc.) express the HTTP *response* contract — they belong at the interface layer. Domain and application exceptions express that something went wrong in your *business logic*. They belong deeper in the stack, where no HTTP knowledge should exist.

Voltis provides two base classes in `voltis/exceptions` for this purpose:

| Class | Layer | Use for |
|---|---|---|
| `DomainException` | `Domain/Exceptions/` | Business rule violations, invariant failures, aggregate state guards |
| `AppException` | `Application/Exceptions/` | Coordination failures, command dispatch errors, application pre-condition violations |

---

## Domain exceptions

A domain exception signals a business rule violation. Extend `DomainException` from `voltis/exceptions` — it sets a readable `name`, accepts the standard `{ cause }` option, and makes the whole exception family matchable by a single `instanceof DomainException` check.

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

Throw it from your domain logic — no `voltis/http` import anywhere:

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

### Wrapping infrastructure errors with cause

When a domain service catches a low-level infrastructure failure (a database error, a network timeout) and needs to re-throw as a domain exception, use the `{ cause }` option so the original error is never silently lost:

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

The `cause` is preserved on the exception chain and appears in the log output when the exception is reported. See [Error cause chaining](./exceptions.md#error-cause-chaining) for the full logging behaviour.

---

## Application exceptions

Application exceptions signal coordination failures — something the application layer cannot resolve. Extend `AppException` from `voltis/exceptions`:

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

## Mapping to HTTP responses

When a domain or application exception escapes to the HTTP layer, a handler translates it into an HTTP response. Two options:

### Per-controller handler

Use a `ControllerExceptionHandler` on the controller responsible for that domain:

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

        return null;
    }
}
```

Attach it to the controller:

```typescript
// modules/Shop/Interface/Controllers/ShopController.ts

export class ShopControllerDefinition extends Controller
{
    protected static override exceptionHandler = ShopControllerExceptionHandler;

    // ...
}
```

### Global handler

Register an `HttpExceptionHandler` on `bootstrap/Kernel.ts` for mappings needed across multiple controllers:

```typescript
// bootstrap/Kernel.ts

import type { ExceptionHandlerMapping } from 'voltis/http';
import { InsufficientStockException } from '@modules/Shop/Domain/Exceptions/InsufficientStockException';
import { ShopDomainExceptionHandler } from '@modules/Shop/Interface/Exceptions/ShopDomainExceptionHandler';

export const exceptionHandlers: ExceptionHandlerMapping[] = [
    { exceptions: [InsufficientStockException], handler: ShopDomainExceptionHandler },
];
```

### Catch-all for an entire exception family

Because all domain exceptions share the `DomainException` base (and all application exceptions share `AppException`), you can register a single catch-all handler for an entire family using the prototype-chain dispatch:

```typescript
// shared/Interface/Exceptions/DomainExceptionAuditHandler.ts

import type { Context } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';
import { DomainException } from 'voltis/exceptions';

export class DomainExceptionAuditHandler extends HttpExceptionHandler
{
    // Reporting-only — logs every unhandled domain exception at warn level
    // and lets the framework default render the JSON 500 response.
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
}
```

```typescript
// bootstrap/Kernel.ts

import { DomainException } from 'voltis/exceptions';
import { DomainExceptionAuditHandler } from '@shared/Interface/Exceptions/DomainExceptionAuditHandler';

export const exceptionHandlers: ExceptionHandlerMapping[] = [
    // Specific handlers first
    { exceptions: [InsufficientStockException], handler: ShopDomainExceptionHandler },

    // Catch-all for any DomainException not claimed by a specific handler above.
    // Because dispatch walks the prototype chain, this matches every subclass
    // of DomainException automatically — including ones added in future modules.
    { exceptions: [DomainException], handler: DomainExceptionAuditHandler },
];
```

The same pattern works for `AppException`:

```typescript
{ exceptions: [AppException], handler: AppExceptionAuditHandler }
```

---

## If nothing handles a domain exception

If a domain or application exception escapes without being claimed by any userland handler, the framework default renders a `500 Internal Server Error` and logs it at `ERROR` level. This is intentional — an unhandled domain exception is a programming mistake (a missing mapping), not a normal client error.

---

## The key design rule

> **Domain and application layers must not import from `voltis/http`.** HTTP status codes, `NotFoundException`, `ValidationException` — none of these belong in your domain. `DomainException` and `AppException` are from `voltis/exceptions`, which has no HTTP coupling. Keep `Domain/` and `Application/` clean. Only `Interface/` (controllers, exception handlers) knows about HTTP.

If you find yourself importing `NotFoundException` from `voltis/http` inside a domain service, replace it with a `DomainException` subclass and map it to the appropriate HTTP response in a `ControllerExceptionHandler` or `HttpExceptionHandler` instead.

---

## Related

- [Exceptions](./exceptions.md) — HTTP exception classes and controller helper methods.
- [Exception Handling](./exception-handling.md) — per-controller and global exception handlers, `ExceptionReport`, and the full exception flow.
