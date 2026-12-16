# Voltis application layer

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before writing an action, a query or a handler, an application service, a contract, a DTO or an application exception, and before calling `commit()` or one of its siblings.

## What the application layer is for

A module's `Application/` carries out its use cases, between the Interface layer (controllers, commands, routes) and the domain. A handler loads what it needs through contracts, asks domain objects to change, stages them, and writes everything with one `await this.commit()`. Where each kind of file goes is in `voltis-app-structure.md`; the domain classes it works with are in `voltis-domain-model.md`.

- **Classes extend the app's bases,** `@shared/Application/Handlers/Handler` and `@shared/Application/Services/Service`, never `voltis/application`'s directly.
- **It never imports `voltis/http` or a class from `Infrastructure/`.** It depends on its own contracts, imported with `import type`.
- **Actions, queries and contracts are tier 2.** On tier 1, a controller changes a table repository's rows and commits them itself; its jobs, listeners and mail still live in this layer.

## Actions, queries and their handlers

- **An action is an intent to change state** (`PlaceOrderAction`), and a **query a request to read it** (`GetCustomerOrdersQuery`): plain classes holding their input as `public readonly` constructor parameters, each beside its handler in `Application/Actions/<Name>/` or `Application/Queries/<Name>/`.
- **The handler declares its own `handle()`,** typed to its action or query; the base declares none. A handler here carries out an action or answers a query; it is not an exception handler.
- **There is no bus.** The controller, console command or job injects the handler and calls `handle()`.
- **The bases declare no constructor.** A handler declares its dependencies and calls `super()` with no arguments. A parameter typed by a contract resolves through the module's service provider; a concrete class needs no binding.

```ts
// modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';
import type { PlaceOrderAction } from './PlaceOrderAction';

export class PlaceOrderHandler extends Handler
{
    public constructor(private readonly orders: OrderRepositoryInterface)
    {
        super();
    }

    public async handle(action: PlaceOrderAction): Promise<string>
    {
        const lines = action.lines.map((line) => OrderLine.create(Sku.create(line.sku), line.quantity, Money.create(line.unitPrice)));
        const order = Order.place(action.customerId, lines);

        this.orders.stage(order);   // no SQL yet
        await this.commit();        // writes the order and its lines, then releases OrderPlaced

        return order.getId();
    }
}
```

- **An action's handler returns at most what the caller needs to refer to the change,** such as the new id, never a domain object.
- **A query's handler returns DTOs,** read through a read-model contract (`OrderSummaryReadModelInterface`) rather than the repository, which loads whole aggregates to change them. A query changes nothing.

## Contracts

A contract is an interface in `Application/Contracts/`, named with an `Interface` suffix, which a class in `Infrastructure/` implements and the module's service provider binds by that name.

```ts
// modules/Orders/Application/Contracts/OrderRepositoryInterface.ts
import type { AggregateRepositoryContract } from 'voltis/application';
import type { Order } from '@modules/Orders/Domain/Entities/Order';

export interface OrderRepositoryInterface extends AggregateRepositoryContract<Order>
{
    findForCustomer(customerId: number): Promise<readonly Order[]>;
}
```

- **An aggregate repository's contract extends `AggregateRepositoryContract<Root>`,** which declares `find()`, `findOrFail()`, `findMany()`, `stage()`, `remove()` and `unstage()`. Declare only the module's own finders; never restate those.
- **The key type defaults to the root's id type.** A composite key passes its key object as the second type argument.
- **`all()`, `query()` and `hardDelete()` are left out on purpose.** Declare `restore()`, `versionOf()` or `expectVersion()` only when the table has the option that adds it: called through a contract, the verb of an option the table lacks compiles and is refused at runtime.
- **Methods take and return domain objects and DTOs,** never a table's rows or a query builder.

## DTOs

```ts
// modules/Orders/Application/DTOs/OrderSummaryDTO.ts
import type { OrderStatus } from '@modules/Orders/Domain/Entities/Order';

export interface OrderSummaryDTO
{
    readonly id: string;
    readonly status: OrderStatus;
    readonly lineCount: number;
    readonly placedAt: string;
}
```

- **A `readonly` interface or type in `Application/DTOs/`,** with no base class, no behaviour and no validation. A read model returns DTOs, a query's handler hands them on, and a resource shapes a response from one.
- **Hand on a DTO, never an entity or a row.** An object the ORM hands out belongs to its request.

## Application services

- **An application service extends `@shared/Application/Services/Service`,** in `Application/Services/`. It holds work that is not one action or query: orchestration several handlers share, a long import, or the state one request holds.
- **It carries the commit methods.** It may stage and leave the commit to its caller, whose `commit()` then writes everything staged together.
- **It is neither a domain service** (pure rules, no base, in `Domain/Services/`) **nor an infrastructure service** (an adapter or client for another system, in `Infrastructure/Services/`).

## The commit methods

`Service`, `Handler`, `Controller`, `Middleware`, `Command`, `Listener`, `Subscriber` and `Job` carry these as `protected` methods. An exception handler, a route closure or a plain class has none: it calls a handler or a service.

| Method | What it does |
| --- | --- |
| `commit(options?)` | Writes everything staged in this scope, whoever staged it. Once the writes stand it runs the `afterCommit()` callbacks, releases the written roots' domain events, then delivers `options.events`. |
| `transactional(work, options?)` | Runs `work` in one database transaction, which commits inside it write into, and resolves to what `work` returns. |
| `discard()` | Drops the staged writes and waiting callbacks. Edits made to objects stay. |
| `afterCommit(callback)` | Queues `callback` for the next `commit()` that stands. |
| `clear()` | Drops the identity map, between batches of a long loop. Refused while writes are staged. |
| `dispatch(event)` | Delivers an application event to its listeners now. |
| `queue(JobClass, payload)` | Queues a job, which exists only if every transaction around the call stands. |

- **One unit of work per scope:** an HTTP request, one console command run, or one job attempt. Inject nothing to reach it.
- **Staging sends no SQL.** A lone `commit()` is already atomic: its statements run in one transaction. Use `transactional()` only for several commits, a commit beside query-builder writes, or a transaction option such as `isolation`.
- **Queue `afterCommit()` before the commit that should run it;** one queued after the last commit never runs. For work after a whole transaction, use its `afterCommit` option.
- **To abandon work, call `discard()` then `clear()`.** `discard()` alone keeps the edits, and a later `stage()` writes them.
- **Await everything.** A commit method called after its scope has ended is refused with `UnitOfWorkUnavailableError`. Work meant to outlive the request is a job.
- **Commit where the work is done,** in the handler, service or controller action, never in a middleware after `next()`: that writes what a failed action staged.
- **Outside any scope,** in a module's `boot()` or a unit test, `commit()` writes nothing, `discard()` and `clear()` do nothing, and `afterCommit()` is refused. Run such work in a scope with `container.runInScope(work)`.
- **Never name a method of your own `commit`, `transactional`, `discard`, `afterCommit`, `clear`, `dispatch` or `queue`.** Name it for what it does: `empty()`, `removeItem()`.

## Application exceptions

```ts
// modules/Orders/Application/Exceptions/PaymentDeclinedException.ts
import { AppException } from 'voltis/exceptions';

export class PaymentDeclinedException extends AppException
{
    public static override readonly displayName: string = 'PaymentDeclinedException';

    public constructor(public readonly orderId: string, options?: { cause?: unknown })
    {
        super(`The payment for order ${orderId} was declined.`, options);
        this.name = 'PaymentDeclinedException';
    }
}
```

- **An `AppException` is a use case that cannot go ahead:** a payment declined, a slug already taken, a record the caller named that does not exist. A broken business rule is a `DomainException`, thrown by the domain.
- **No status code and no `voltis/http`.** The Interface layer maps it to a response; unmapped, it is logged and answered with a 500.
- **Wrap a lower-level failure with `{ cause }`,** so the original error reaches the log.
- **A missing row needs no exception of your own:** `findOrFail()` throws `EntityNotFoundError`, answered with a 404, or the error its `notFound` option returns.

## `Result` against throwing

| Return `Result` from `voltis/utilities` when | Throw when |
| --- | --- |
| Failure is a normal outcome the caller branches on inline: a parser, a validator, a finder of your own whose "not found" carries a typed reason | A business rule is broken, the infrastructure fails, the code is misused, or the exception handlers should answer it |

- **Build it with `Result.ok(value)` and `Result.error(error)`,** and branch on `result.ok`, which narrows `value` and `error`. `match()`, `map()` and `unwrapOr()` also work on it.
- **The error is always a typed `Error` subclass:** an `AppException` or a `DomainException` of your own, or a module's own error class. Never a string, a code or a bare `Error`.
- **It is a function's signature, never a transport:** a controller or route handler never returns one.
- **`unwrap()` re-throws the error.** If every caller unwraps, the function should throw instead.
- **The repositories' finders return no `Result`:** `find()` returns the object or `null`, and `findOrFail()` throws.

## Mistakes to avoid

- A handler importing a class from `Infrastructure/`, or a contract imported without `import type`.
- A handler returning an entity or a row, or a screen's query loading aggregates through the repository.
- A contract restating `find()` or `stage()`, or typed with `MutableRow` or `InferRow`.
- A `commit()` left out after `stage()`, or work left running when the handler returns.
- `this.dispatch()` with a domain event: the commit releases it.
- An application exception carrying a status code, or an HTTP exception thrown from a handler.
- `Result` with a string error, or returned from a controller.

## Read next

- `../../docs/core-concepts/application-layer.md`: handlers, services, the commit methods, DTOs and testing a handler.
- `../../docs/database/orm/unit-of-work.md`: what a commit plans and writes, and its refusals.
- `../../docs/database/orm/aggregate-repositories.md`: `AggregateRepositoryContract`, read models and one aggregate per transaction.
- `../../docs/core-concepts/domain-exceptions.md`: application exceptions, and mapping them to HTTP.
- `../../docs/utilities/result.md`: `Result`, and when to throw instead.
