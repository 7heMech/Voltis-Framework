# Domain and Application Exceptions

Not every exception your application throws is an HTTP error. The HTTP exception classes (`NotFoundException`, `ValidationException`, etc.) express the HTTP *response* contract — they belong at the interface layer. Domain and application exceptions express that something went wrong in your *business logic*. They belong deeper in the stack, where no HTTP knowledge should exist.

---

## Domain exceptions

A domain exception signals a business rule violation. It lives in `Domain/Exceptions/` inside the module that owns the rule, and extends the native `Error` class directly — no `voltis/http` import, no HTTP status code.

```
modules/Shop/
  Domain/
    Exceptions/
      InsufficientStockException.ts
      OrderAlreadyProcessedException.ts
```

```typescript
// modules/Shop/Domain/Exceptions/InsufficientStockException.ts

export class InsufficientStockException extends Error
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

Throw it from your domain logic as a plain TypeScript class:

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

The domain layer never imports from `voltis/http`. It throws a plain `Error` subclass. HTTP mapping happens at the interface boundary.

### Wrapping infrastructure errors with cause

When a domain service catches a low-level infrastructure failure (a database error, a network timeout) and needs to re-throw as a domain exception, use the standard `{ cause }` option so the original error is never silently lost:

```typescript
// modules/Shop/Domain/Services/StockAllocationService.ts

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

The `cause` is preserved on the exception chain. When the exception is later reported via `ExceptionReport`, the original infrastructure error (including its stack trace) is accessible at `exception.cause` and will appear in the log output — see [Error cause chaining](./exceptions.md#error-cause-chaining) for the full logging behaviour.

---

## Application exceptions

Application exceptions signal coordination failures — something the application layer cannot resolve (not a domain rule violation, but an infrastructure or command-dispatch failure). They live in `Application/Exceptions/` inside the relevant module.

```
modules/Shop/
  Application/
    Exceptions/
      OrderAlreadyProcessedException.ts
```

```typescript
// modules/Shop/Application/Exceptions/OrderAlreadyProcessedException.ts

export class OrderAlreadyProcessedException extends Error
{
    public readonly orderId: string;

    public constructor(orderId: string)
    {
        super(`Order '${orderId}' has already been processed and cannot be modified.`);
        this.name = "OrderAlreadyProcessedException";
        this.orderId = orderId;
    }
}
```

---

## Mapping to HTTP responses

When a domain or application exception escapes to the HTTP layer, a handler translates it into an HTTP response. Two options:

### Per-controller handler

Use a `ControllerExceptionHandler` on the controller responsible for that domain. The handler intercepts the exception and shapes the response:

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

Register an `HttpExceptionHandler` on `bootstrap/Kernel.ts` when the same mapping is needed across multiple controllers:

```typescript
// bootstrap/Kernel.ts

import type { ExceptionHandlerMapping } from 'voltis/http';
import { InsufficientStockException } from '@modules/Shop/Domain/Exceptions/InsufficientStockException';
import { ShopDomainExceptionHandler } from '@modules/Shop/Interface/Exceptions/ShopDomainExceptionHandler';

export const exceptionHandlers: ExceptionHandlerMapping[] = [
    { exceptions: [InsufficientStockException], handler: ShopDomainExceptionHandler },
];
```

---

## If nothing handles a domain exception

If a domain or application exception escapes without being claimed by any userland handler, the framework default renders a `500 Internal Server Error` and logs it at `ERROR` level. This is intentional — an unhandled domain exception is a programming mistake (a missing mapping), not a normal client error.

---

## The key design rule

> **Domain and application layers must not import from `voltis/http`.** HTTP status codes, `NotFoundException`, `ValidationException` — none of these belong in your domain. Keep `Domain/` and `Application/` clean of HTTP coupling. Only `Interface/` (controllers, exception handlers) knows about HTTP.

If you find yourself importing `NotFoundException` from `voltis/http` inside a domain service, replace it with a domain exception class in `Domain/Exceptions/` and map it to the appropriate HTTP response in a `ControllerExceptionHandler` or `HttpExceptionHandler` instead.

---

## Related

- [Exceptions](./exceptions.md) — HTTP exception classes and controller helper methods.
- [Exception Handling](./exception-handling.md) — per-controller and global exception handlers, `ExceptionReport`, and the full exception flow.
