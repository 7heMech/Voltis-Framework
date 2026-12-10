# The application layer

The application layer is the code between a module's interface — its controllers, commands and routes — and its domain. It carries out the module's use cases: a handler places an order, an application service imports a file of orders, a query handler answers a screen's read. It loads what it needs through its contracts, asks the domain objects to change, stages what changed — `this.orders.stage(order)` — and writes it with one call, `await this.commit()`.

`voltis/application` gives this layer its bases — `Service`, `Handler` and `Job`, and for events `ApplicationEvent`, `Listener`, `Subscriber` and `Publisher` — and the types its code is written against. `Service`, `Handler`, `Job`, `Listener` and `Subscriber` carry the commit methods — `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` — which reach the request's unit of work, so application code writes through the [ORM](../database/orm/index.md) without touching a connection, and `dispatch()`, which announces an [event](../events/index.md). The domain objects it works with are taught on [The domain model](./domain-model.md), and the repositories it stages through on [Aggregate repositories](../database/orm/aggregate-repositories.md) and [Table repositories](../database/orm/table-repositories.md).

```typescript
// modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import type { PlaceOrderAction } from './PlaceOrderAction';

/** Places an order, writes it with its lines, and hands back its id. */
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
        await this.commit();        // writes the order and its lines

        return order.getId();
    }
}
```

The application layer here is a layer of a module, not the System module's `Application` class, which boots and runs the app.

---

## What `voltis/application` exports

| Export | What it is |
|---|---|
| `Handler` | The base of an action or query handler. |
| `Service` | The base of an application service. |
| `Job` | The base of a job: work that runs on the queue, with the plain data it carries as its payload, taught on [Jobs](../queue/jobs.md). |
| `ApplicationEvent` | The base of an application event: something that happened in the application, which other modules may hear. |
| `Listener` | The base of a listener: a class reacting to one kind of event. |
| `Subscriber` | The base of a subscriber: one class handling several events. |
| `Publisher` | The base of a publisher: one class declaring the domain events its module makes public. |
| `CommitOptions` | The type of `commit()`'s options: the `events` to deliver once its writes stand. |
| `TransactionalOptions` | The type of `transactional()`'s options: every transaction option, plus `connection`, `afterCommit` and `events`. |
| `AggregateRepositoryContract` | The interface a module's aggregate repository contract extends, taught on [Aggregate repositories](../database/orm/aggregate-repositories.md). |

`CommitOptions`, `TransactionalOptions` and `AggregateRepositoryContract` are exported from `voltis/application` alone; `voltis/database` exports none of them.

An app never extends the framework's classes directly. A new app ships its own bases, `shared/Application/Handlers/Handler.ts` and `shared/Application/Services/Service.ts`, each an empty class over the framework's, so app-wide conventions have one home, and the same for jobs, in `shared/Application/Jobs/Job.ts`, and for events, under `shared/Application/Events/` and `shared/Application/Listeners/`. Concrete classes extend those, through `@shared/Application/Handlers/Handler` and `@shared/Application/Services/Service`.

---

## Handlers

A handler carries out one action — a state change, such as placing an order — or answers one query. It sits beside the action or query it takes, in the module's `Application/Actions/<Name>/` or `Application/Queries/<Name>/` folder: `PlaceOrderAction` and `PlaceOrderHandler`, `GetCustomerOrdersQuery` and `GetCustomerOrdersHandler`.

- **The base declares no `handle()`.** Each handler declares its own, typed to the action or query it takes and to what it hands back.
- **There is no bus.** A controller or a command injects the handler and calls `handle()` itself, so the call is an ordinary method call that the compiler checks.
- **An action's handler hands back at most what the caller needs to refer to the change**, such as the new order's id — never a domain object. A query's handler hands back DTOs.
- **It is not an exception handler.** The name is the pattern's: a `PlaceOrderHandler` beside its `PlaceOrderAction`.

The controller that places an order injects the handler and passes it the validated input:

```typescript
// Illustrative — OrderController.store, from the Orders module
public async store(context: Context): Promise<HttpResponse>
{
    const input = await context.request.validate(PlaceOrderRequest);
    const orderId = await this.placeOrder.handle(new PlaceOrderAction(input.customerId, input.lines));

    return context.response.json({ data: { id: orderId } }, HttpStatus.CREATED);
}
```

A query reads through a read model, not through the repository, which loads whole aggregates to change them:

```typescript
// modules/Orders/Application/Queries/GetCustomerOrders/GetCustomerOrdersHandler.ts
import { Handler } from '@shared/Application/Handlers/Handler';
import type { OrderSummaryDTO } from '@modules/Orders/Application/DTOs/OrderSummaryDTO';
import type { OrderSummaryReadModelInterface } from '@modules/Orders/Application/Contracts/OrderSummaryReadModelInterface';
import type { GetCustomerOrdersQuery } from './GetCustomerOrdersQuery';

/** Answers a GetCustomerOrdersQuery from the orders read model. */
export class GetCustomerOrdersHandler extends Handler
{
    public constructor(private readonly orderSummaries: OrderSummaryReadModelInterface)
    {
        super();
    }

    public async handle(query: GetCustomerOrdersQuery): Promise<readonly OrderSummaryDTO[]>
    {
        return await this.orderSummaries.forCustomer(query.customerId);
    }
}
```

---

## Services

An application service coordinates work that is not a single action or query: orchestration several handlers share, a long-running import, or the state one request holds. It lives in the module's `Application/Services/` and extends the shared `Service` base.

It is neither of the other kinds of service a module can hold:

- **A domain service** (`Domain/Services/`) is pure business logic over domain types. It never commits, and extends nothing from `voltis/application` — see [The domain model — Domain services](./domain-model.md#domain-services).
- **An infrastructure service** (`Infrastructure/Services/`, an `…Adapter`, `…Client` or `…Service`) adapts a technology, such as a payment provider's API.

A console command that reads an import file hands its orders to `OrderImportService`, which places them all and writes them with one commit:

```typescript
// modules/Orders/Application/Services/OrderImportService.ts
import { Service } from '@shared/Application/Services/Service';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';
import type { PlaceOrderLine } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderAction';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';

/** One order read from an import file. */
export type ImportedOrder = {
    readonly customerId: number;
    readonly lines: readonly PlaceOrderLine[];
};

/** Places the orders an import file holds, and hands back how many it placed. */
export class OrderImportService extends Service
{
    public constructor(private readonly orders: OrderRepositoryInterface)
    {
        super();
    }

    public async import(importedOrders: readonly ImportedOrder[]): Promise<number>
    {
        for (const importedOrder of importedOrders)
        {
            this.orders.stage(this.placeOrder(importedOrder));
        }

        await this.commit();   // every order and its lines, or none

        return importedOrders.length;
    }

    private placeOrder(importedOrder: ImportedOrder): Order
    {
        const lines = importedOrder.lines.map((line) => OrderLine.create(Sku.create(line.sku), line.quantity, Money.create(line.unitPrice)));

        return Order.place(importedOrder.customerId, lines);
    }
}
```

The one commit writes the orders and their lines in a transaction of its own, so the file's orders stand or fall together: an INSERT into `orders` and one into `order_lines`, each split into several once its rows number more than 65,535 divided by the columns its table declares, rounded down — 13,107 for these five-column tables — since one PostgreSQL statement carries at most 65,535 parameters. The unit of work keeps every order it placed until the scope ends, so an import too large to keep all at once commits in batches, clearing between them. Batches committed outside a transaction keep memory flat, each batch standing on its own; batches committed inside one transaction stand or fall together, and memory still grows with the file: see [`transactional()`](#transactional).

A plain class that needs the commit methods extends `Service`: the methods come only with the bases (see [The commit methods](#the-commit-methods)).

---

## Constructors and dependencies

None of the bases declares a constructor. The container reads a class's own constructor, so a subclass declares the dependencies it needs and calls `super()` with no arguments, as `PlaceOrderHandler` does above. A base class of your own that takes dependencies is different: its subclasses each declare a constructor that passes them on ([Service container — A base class of your own with dependencies](./service-container.md#a-base-class-of-your-own-with-dependencies)). The commit methods need no injected dependency: they reach the request's unit of work through the framework.

A dependency typed by a contract, such as `OrderRepositoryInterface`, resolves through the binding in the module's service provider, which names the class that implements it ([Service providers](./service-providers.md)). A concrete class, such as a table repository, resolves with no binding at all.

---

## The commit methods

Every base that runs application work — `Service`, `Handler`, `Controller`, `Middleware`, `Command`, `Listener`, `Subscriber` and `Job` — carries the same commit methods, as `protected` members, so a class and its subclasses call them and nothing else can:

| Method | What it does inside a request scope |
|---|---|
| `commit(options?: CommitOptions): Promise<void>` | Writes everything the scope's unit of work has staged; the callbacks waiting for it run once its writes stand, then the domain events of the aggregates it wrote are released, then the events `options.events` declares are delivered. |
| `transactional<ResultType>(work: () => Promise<ResultType>, options?: TransactionalOptions<ResultType>): Promise<ResultType>` | Runs `work` in a database transaction, which the commits inside it write into, and resolves to what `work` returned. |
| `discard(): void` | Drops the staged writes and the waiting callbacks, writing nothing. |
| `afterCommit(callback: () => void \| Promise<void>): void` | Queues `callback`, which may return a promise, for the next `commit()` that stands. |
| `clear(): void` | Drops the identity map, so the objects a long loop has loaded can go. |

Code with no such base has no commit methods: an exception handler, a route closure, a class that only implements `MiddlewareContract`, a plain class. It calls a service or a handler that has them, or uses the query builder directly.

The unit of work itself is built in. Every request scope — an HTTP request, one console command run, or one attempt at a job — has one, created on first use, holding the scope's identity map, its staged writes and its waiting callbacks. It is not a container service: an app registers nothing for it and injects nothing to reach it. How it plans, orders and writes a commit is taught on [The unit of work](../database/orm/unit-of-work.md).

### `commit()` writes what the scope staged

A `commit()` writes everything the scope's unit of work has staged, whichever repository and whichever class staged it. A controller's `this.commit()` writes what a service or a handler it called staged, and the handler's own `commit()` writes what the controller staged before calling it: there is one unit of work per scope, and no class owns a share of it.

- **Nothing is written until a commit.** Staging is synchronous and sends no SQL; a commit is the one place the staged writes reach the database.
- **A scope's commits run one at a time, in the order they were called.** Each is planned when its turn comes, so it writes what is staged by then; code running under `Promise.all` in one request shares the one unit of work.
- **Some refusals come before any SQL, others from the database.** What a commit can tell it cannot write, it refuses before any SQL, with the error naming the object or the rule. What only the database can report — a unique violation ([`UniqueViolationError`](../database/errors.md#uniqueviolationerror), or the app's own error where the repository translates it with `duplicateOf()`, as [Table repositories](../database/orm/table-repositories.md) teaches), or a row deleted since it was loaded, or, on a repository that checks a version column, saved by someone else since ([`StaleEntityError`](../database/errors.md#staleentityerror)) — surfaces from the statement that meets it.
- **A commit's shape follows what it writes.** One statement runs on its own; two or more run in a transaction of their own; inside a read-write transaction on the writes' connection, the commit writes into that transaction; inside a read-only one, a commit with writes is refused before any SQL ([`CommitInReadOnlyTransactionError`](../database/errors.md#commitinreadonlytransactionerror)). [The unit of work](../database/orm/unit-of-work.md) teaches each shape and its failures.

A command called in-process with `app().callCommand(...)` runs in a scope of its own, inside its caller's request, with a unit of work of its own: its `commit()` writes what it staged, and its caller's `commit()` what the caller staged. It can read its caller's objects, but cannot stage one its caller's unit of work tracks — one the caller loaded, or one a commit of the caller's wrote ([`CrossRequestEntityError`](../database/errors.md#crossrequestentityerror)). A command that declares `runsInRequestScope = false` runs outside any scope even when called in-process, so its commit methods act as they do [outside a scope](#outside-a-scope-and-after-one). [Where state lives](../database/orm/where-state-lives.md) teaches how objects move between the two.

### `afterCommit()`

`afterCommit(callback)` queues work that should happen only once the writes stand — a notification, a log line, a cache refresh. Queue it before the commit that should carry it:

```typescript
// Illustrative — PlaceOrderHandler.handle, logging once the order is written
const orderId = order.getId();

this.orders.stage(order);
this.afterCommit(() =>
{
    log().channel('Orders').info('Order placed', { orderId: orderId });
});
await this.commit();   // writes the order, then runs the callback

return orderId;
```

- **The next `commit()` that stands takes every waiting callback,** in the order they were queued, and runs them once its writes stand. Inside a transaction, it hands them to that transaction, to run after its COMMIT.
- **A commit with nothing to write runs them at once,** or hands them to the surrounding transaction.
- **A commit refused before any SQL, or whose writes fail and roll back, leaves them waiting** for the next commit. One whose writes stand, or may, though the commit failed — its answer lost with the connection, or a lone statement whose rows did not match the plan or could not be decoded ([`CommitIntegrityError`](../database/errors.md#commitintegrityerror)) — drops them unrun.
- **A callback no later commit takes never runs.** When a scope completes with callbacks still waiting, the request-end report logs a warning on the `Database` channel naming their count ([Monitoring](../database/monitoring.md)).
- **A callback that throws** follows the `database.transactions.afterCommitHookFailure` setting, `'log'` by default, when the commit ran outside any transaction. A callback handed to a transaction joins its hooks, so it follows that transaction's `afterCommitHookFailure` option when one was given ([Transactions — Hooks](../database/transactions.md#hooks--aftercommit-and-afterrollback)).

Work that should run after a whole `transactional()` belongs in its `afterCommit` option, described below.

### `discard()`

`discard()` drops the scope's staged writes and its waiting callbacks without touching the database. The objects the scope loaded stay tracked, with whatever changes were made to them in memory, so staging one again writes it.

Those changes stay on the objects, so when the scope completes, the request-end report warns of objects changed and never staged — outside production, or in production too when the `database.orm.warnUnstagedChangesInProduction` setting is on. To abandon the work on purpose, call `discard()` and then `clear()`.

Inside a transaction, a rollback of the work that discarded puts back the writes it dropped for objects on that transaction's connection, and the callbacks when the innermost transaction rolls back; a write for a connection with no transaction open stays dropped ([The unit of work](../database/orm/unit-of-work.md)).

### `clear()`

`clear()` drops the identity map, so a loop over many rows holds only the batch it is on: a row read again builds a new object, and an object the loop kept still commits as an UPDATE when it is staged again — though not in a commit that also writes its row through the new object, which is refused before any SQL, with [`UntrackedRowError`](../database/errors.md#untrackedrowerror) (`row-written-twice`). The waiting callbacks stay queued.

It is refused while writes are staged, since the staged writes hold their objects until a commit writes them, with [`StagedWritesPendingError`](../database/errors.md#stagedwritespendingerror):

```
clear() was refused: 1 staged write has not been committed, and the staged set holds the objects they belong to until a commit writes them, so clearing would let none of them go. Call commit() or discard() first.
```

So a loop commits each batch, then clears. A repository's `chunk()` walk needs no `clear()`: it lets each batch go before it reads the next, so only a batch whose callback throws, or the last batch of a `for await` loop left by a `break`, a `return` or a throw from its body, stays; a batch whose loading throws is let go of too, before the error ends the walk ([Working at scale](../database/orm/working-at-scale.md)).

---

## `transactional()`

A single `commit()` is already atomic. `transactional(work, options?)` is for work that must stand or fall together beyond one commit: several commits, a commit beside query-builder writes, or work that needs a transaction option such as an isolation level. It runs `work` in a database transaction on `options.connection`, or the default connection, commits when `work` returns, rolls back when it throws, and resolves to what `work` returned.

The import service above keeps every order of the file tracked through its one commit. For a large import whose orders must still stand or fall together, it commits in batches inside one transaction, and clears between them, so the identity map holds one batch of orders at a time and each commit's INSERTs carry one batch's rows:

```typescript
// Illustrative — OrderImportService, committing a large import in batches
private static readonly batchSize = 500;

public async import(importedOrders: readonly ImportedOrder[]): Promise<number>
{
    return await this.transactional(async () =>
    {
        for (let start = 0; start < importedOrders.length; start += OrderImportService.batchSize)
        {
            for (const importedOrder of importedOrders.slice(start, start + OrderImportService.batchSize))
            {
                this.orders.stage(this.placeOrder(importedOrder));
            }

            await this.commit();   // writes this batch into the transaction
            this.clear();          // empties the identity map before the next batch
        }

        return importedOrders.length;
    });
}
```

Every batch's writes stand or fall with the transaction at its COMMIT. Memory does not stay flat, though: inside a transaction each commit keeps the orders it wrote until the transaction ends, so that a rollback can put them back, and the whole import is held by its end. An import that must keep memory flat commits each batch, then clears, outside any transaction, and gives up all-or-nothing: a failure leaves the batches committed before it standing ([Working at scale — What a walk releases](../database/orm/working-at-scale.md#what-a-walk-releases)).

`transactional()` runs the same transaction as `db().transaction()`: builder writes inside `work` join it, as [Transactions — Ambient participation](../database/transactions.md#ambient-participation--everything-inside-joins) teaches. In application code it is the spelling to reach for, since it adds the `connection` and `afterCommit` options; `db().transaction()` suits builder-only work.

### What a commit inside it writes

- **`transactional()` writes nothing staged by itself.** Staged writes reach a read-write transaction only through a `commit()` inside `work`, which writes them into it as a savepoint scope of it. They stand when the transaction commits, and its callbacks wait for that COMMIT.
- **What no commit inside takes is dropped.** Writes `work` stages for the transaction's connection, and callbacks it queues with `afterCommit()`, that no `commit()` inside takes are dropped when the transaction's COMMIT is sent, with a warning on the `Database` log channel. A rollback drops them silently.
- **A read-only transaction refuses a commit with writes.** Opened with `readOnly: true`, the transaction is one in which the server refuses writes to the application's tables, so a `commit()` inside `work` with writes for its connection is refused before any SQL with [`CommitInReadOnlyTransactionError`](../database/errors.md#commitinreadonlytransactionerror), naming the connection and the side it runs on, and so is one in a `transactional()` nested inside it, which joins it. A commit with nothing to write is not refused. What `work` stages there for the transaction's connection is dropped at its COMMIT, with a warning, so stage and commit the writes after the transaction ends, or in a read-write one.
- **A rollback undoes the work's staging.** Staging, `unstage()` and `discard()` calls made inside `work`, for objects on the transaction's connection, are undone; a change for an object on another connection is not the transaction's, and stands. Work staged before the transaction began is left as it was, unless a `commit()` inside takes it: a commit writes everything staged, so a rollback then undoes that work too, and does not stage it again. The same holds for callbacks queued before the transaction: a `commit()` inside takes them with the rest and hands them to the transaction, so they run after its COMMIT, and a rollback drops them unrun. Edits made to objects in memory are not undone, but the transaction's own rollback lets go of every object `work` first loaded from a table on its connection, so the next read of that row builds a fresh object ([Retries](#retries)).
- **A commit writes through one connection.** When the staged writes belong to more than one connection, a `commit()` is refused before any SQL with [`CommitSpansConnectionsError`](../database/errors.md#commitspansconnectionserror), inside a transaction or outside one — so a write staged for another connection blocks every commit inside the transaction that also has the transaction's own writes staged. A `commit()` inside the transaction whose writes all belong to another connection is refused the same way, unless a transaction is open on that connection too, which it writes into instead.
- **Work `work` leaves running is refused once the transaction settles.** Work `work` started and did not await may still run when the transaction begins to commit or roll back. From then on, a change it makes that would belong to the transaction — staging or unstaging an object of the transaction's connection, a `discard()` or a `commit()` of writes on that connection, or a callback queued, handed on or dropped while the transaction is the innermost one it runs in — is refused before anything changes, with [`TransactionSettledError`](../database/errors.md#transactionsettlederror), and so are the rows of a repository read or an upsert it started, when they come back by then. Await everything `work` starts before it returns.
- **Only a commit that runs in the transaction takes what it staged.** A commit from code that does not run in `work` — a `Promise.all` sibling started beside `transactional()` — writes what was staged outside any transaction and leaves what `work` staged, and the callbacks it queued, to the transaction.

[The unit of work](../database/orm/unit-of-work.md) teaches these rules in full, with the warning's wording.

### Options

`TransactionalOptions<ResultType>` takes every transaction option — `isolation`, `readOnly`, `deferrable`, `retries`, `statementTimeoutMs`, `lockTimeoutMs`, `idleInTransactionTimeoutMs` and `afterCommitHookFailure`, each as [Transactions — Options](../database/transactions.md#options) describes it — and adds its own:

| Option | What it does |
|---|---|
| `connection` | The connection to run on, by its name in `config/database.ts`. Omitted, the default connection. |
| `afterCommit` | A callback that receives what `work` returned and runs once, after the outermost COMMIT, after the callbacks the commits inside `work` handed to the transaction. A rolled-back or retried attempt discards it, and a failure follows the transaction's `afterCommitHookFailure`. |
| `events` | Application events to deliver once, after the outermost COMMIT, behind the `afterCommit` callback: an array, or a function called with what `work` returned once it returns. A rolled-back or retried attempt discards them ([Events after a commit](../events/events-after-a-commit.md)). |

The `afterCommit` option is for the code that owns the transaction; the `afterCommit()` method is for code that only stages and commits inside it. `transactional()` takes `connection`, `afterCommit` and `events` out before it opens the transaction, so the nesting rule below never compares them.

```typescript
// Illustrative — PlaceOrderHandler.handle, logging once the transaction commits
return await this.transactional(async () =>
{
    this.orders.stage(order);
    await this.commit();

    return order.getId();
}, {
    afterCommit: (orderId) =>
    {
        log().channel('Orders').info('Order placed', { orderId: orderId });
    },
});
```

### Nesting

- **On the same connection, a `transactional()` inside a transaction joins it** as a savepoint scope, whichever base, or `db().transaction()`, opened the outer one. If the inner `work` throws, only the inner work rolls back, its commits included, and the error reaches the outer `work`, which may catch it and carry on — apart from a deadlock, a serialisation failure or a lost connection, which ends the whole transaction ([Transactions — Savepoints](../database/transactions.md#savepoints--partial-failure-without-losing-the-transaction)). The objects the inner work first loaded stay in the identity map, with its edits, since a savepoint scope's rollback lets none go.
- **A nested call's options must be absent or equal to the transaction's,** since a savepoint cannot change the transaction it joins. A mismatch throws [`TransactionOptionsInvalidError`](../database/errors.md#transactionoptionsinvaliderror), naming the option and both values, and `retries` is refused outright on a nested call:

  ```
  'retries' is only honoured on the outermost transaction — remove it from this nested transaction() call and set the retry policy on the outermost call or via 'database.transactions.defaultRetries'; if this scope is a deliberate partial-failure boundary, write it as trx.savepoint(...), which carries no options at all.
  ```

- **On another connection, it opens an independent transaction**, which commits or rolls back on its own.

### Retries

`retries`, on the outermost call, re-runs the whole of `work` from a fresh BEGIN after a deadlock or a serialisation failure, each attempt a transaction of its own; omitted, the `database.transactions.defaultRetries` setting applies, `0` in a new app ([Transactions — Automatic retry](../database/transactions.md#automatic-retry)). What a failed attempt staged inside is undone, and its `afterCommit` option dropped, before `work` runs again. Its edits to objects in memory are not undone, but its rollback lets go of every object it first loaded — through a finder, a query, a relation or an aggregate's parts, from a table on the transaction's connection — so a read inside the next attempt builds that object afresh, from its row as the database holds it then. These objects still carry the failed attempt's edits:

- **An object the attempt did not first load.** One the request held when the attempt began, loaded before `transactional()`, or one read meanwhile outside the transaction — by other work of the request, or from a table on another connection — stays in the identity map with the attempt's edits, and a read inside the next attempt hands back that same object, edited. Relations the failed attempt loaded onto it still hold that attempt's objects, edits included, until `work` loads them again.
- **An object your code kept from a failed attempt,** in a variable outside `work`. It has left the identity map, so a read in the next attempt builds a second object for its row, while the kept one keeps the failed attempt's edits and its record: staging it writes them, and a commit that would write the row through both objects is refused before any SQL with [`UntrackedRowError`](../database/errors.md#untrackedrowerror) (`row-written-twice`).

So load inside `work` the objects it changes, never before it, and carry no object from one attempt into the next. Where `work` must change an object held from before, make its edits hold however many times it runs — set a value, never build on the one the object holds by incrementing or appending to it ([The unit of work — What to watch](../database/orm/unit-of-work.md#what-to-watch)). Restoring the edits themselves on a rollback is *Not yet implemented*.

---

## Events

The bases that carry the commit methods carry `dispatch()` too, as a `protected` member. It delivers an event to its listeners now, and resolves once every one has run:

```typescript
// Illustrative — inside a handler
await this.dispatch(new OrderShippedEvent(action.orderId, action.trackingNumber));
```

An announcement that should be made only if its writes stand goes on the commit instead, and a domain event needs no call at all, since the commit that writes its aggregate releases it:

```typescript
// Illustrative — inside a handler
this.orders.stage(order);                                            // Order.place() recorded OrderPlaced
await this.commit({ events: () => [new ReceiptIssuedEvent(order.getId())] });   // OrderPlaced, then ReceiptIssuedEvent
```

Reactions live in this layer as well, in a module's `Application/Listeners/`: a `Listener` reacts to one kind of event, and a `Subscriber` handles several. Both are built by the container, and carry the commit methods and `dispatch()`. A module wires them in its `events()` hook ([Registering](../events/registering.md)). The whole subject is on [Events](../events/index.md).

---

## Jobs

The bases that carry the commit methods carry `queue()` too, as a `protected` member. It queues a job, with the plain data it reads as `this.payload`:

```typescript
// Illustrative — inside a handler, with a SendReceiptJob of your own
await this.queue(SendReceiptJob, { orderId: order.getId() });
```

A job exists only if every transaction around the call stands: inside a transaction, it goes in with the transaction or waits for its COMMIT, so a rollback drops it ([Queueing](../queue/queueing.md)). A class extending one of these bases therefore cannot declare an instance member named `queue`; a job's `static queue`, which names the queue it goes on, is no conflict.

A job class lives in a module's `Application/Jobs/` and extends the app's `@shared/Application/Jobs/Job`. Writing one is taught on [Jobs](../queue/jobs.md), and the whole subject on [Jobs and Queues](../queue/index.md).

## Outside a scope, and after one

The commit methods work on the calling code's request scope. Code can also run outside any scope — a module's `boot()`, the `serve` process, a command declaring `runsInRequestScope = false`, a unit test that opened none — or after its scope has ended, in a promise or a timer that outlived the request:

| Method | Outside any request scope | After its scope has ended |
|---|---|---|
| `commit()` | Writes nothing. The events declared on it wait for the COMMIT of the transaction around the call or, outside any transaction, are dispatched at once. | Refused. |
| `discard()` | Does nothing. | Refused. |
| `clear()` | Does nothing. | Refused. |
| `afterCommit()` | Refused (`no-scope`), since no commit would ever run the callback. | Refused. |
| `transactional()` | Runs its transaction: the commits inside it write nothing and hold the events declared on them for the COMMIT, staging inside it is refused (`no-scope`), and its `afterCommit` option still runs after the COMMIT. | Refused. |

Each refusal is a [`UnitOfWorkUnavailableError`](../database/errors.md#unitofworkunavailableerror), with the call as its `operation`. Outside a scope its `reason` is `'no-scope'`, and its message points to the way to run such work in a scope of its own:

```
afterCommit() needs the unit of work, which lives in a request scope, and no scope is active: this code runs outside any HTTP request, console command or job (a module's boot(), the serve process, or a command declaring runsInRequestScope = false). Run work outside a request through container.runInScope(...), which opens a scope of its own and ends it when the work settles.
```

After the scope has ended, its `reason` is `'scope-ended'`. Work that outlived its scope is work nothing awaits, so this error reaches no exception handler: the framework logs it as an unhandled rejection ([Uncaught failures](../system/uncaught-failures.md)).

```
commit() ran after the request scope it belongs to had ended, or was still running when it ended: a promise or timer outlived the HTTP request, console command or job that started it, and that scope's unit of work is gone. Await the work before the handler, command or job returns.
```

`commit()`, `discard()` and `clear()` do nothing outside a scope even with nothing booted — a `commit()` only hands on the events declared on it, and with nothing booted does nothing at all — which is what lets a handler be tested on its own (below). `transactional()` opens a transaction in a scope and outside one, so it needs the Database module booted: with nothing booted it throws `GlobalServiceNotBoundError` from `voltis/container`, naming the unit of work.

---

## DTOs

A DTO carries data from the application layer to the interface: a read model returns DTOs, a query handler hands them back, and a [resource](./http/resources.md) takes one to shape a response. It is a `readonly` interface or type in the module's `Application/DTOs/`, with no behaviour, no validation and no framework base — nothing in `voltis/application` declares or checks one.

```typescript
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

---

## Testing a handler

A handler or a service that uses only `commit()`, `discard()`, `clear()` and `dispatch()` needs no database and no request scope in a unit test. Give it an in-memory implementation of its contract: outside a scope its commit methods do nothing, and the entities it builds are plain objects.

The in-memory repository implements the module's contract over a `Map`, and records what was staged and removed so a test can assert on it:

```typescript
// modules/Orders/Infrastructure/Persistence/InMemoryOrderRepository.ts
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import type { Order } from '@modules/Orders/Domain/Entities/Order';

/**
 * The orders contract held in memory, for a handler's unit test: no
 * database, and no request scope.
 */
export class InMemoryOrderRepository implements OrderRepositoryInterface
{
    public readonly staged: Order[] = [];
    public readonly removed: Order[] = [];

    private readonly stored: Map<string, Order> = new Map();

    public constructor(orders: readonly Order[] = [])
    {
        for (const order of orders)
        {
            this.stored.set(order.getId(), order);
        }
    }

    public async find(key: string): Promise<Order | null>
    {
        return this.stored.get(key) ?? null;
    }

    public async findOrFail(key: string): Promise<Order>
    {
        const order = this.stored.get(key);

        if (order === undefined)
        {
            throw new Error(`No order has the id '${key}'.`);
        }

        return order;
    }

    public async findMany(keys: readonly string[]): Promise<readonly Order[]>
    {
        return [...new Set(keys)].sort().flatMap((key) => this.stored.get(key) ?? []);
    }

    public async findForCustomer(customerId: number): Promise<readonly Order[]>
    {
        return [...this.stored.values()].filter((order) => order.getCustomerId() === customerId);
    }

    public stage(order: Order): void
    {
        this.staged.push(order);
        this.stored.set(order.getId(), order);
    }

    public remove(order: Order): void
    {
        this.removed.push(order);
        this.stored.delete(order.getId());
    }

    public unstage(order: Order): void
    {
        const position = this.staged.indexOf(order);

        if (position !== -1)
        {
            this.staged.splice(position, 1);
        }
    }
}
```

A test builds the handler over it, with nothing booted:

```typescript
// Illustrative — a Bun test file, kept wherever the app keeps its tests.
import { expect, test } from 'bun:test';

import { PlaceOrderAction } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderAction';
import { PlaceOrderHandler } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler';
import { EmptyOrderException } from '@modules/Orders/Domain/Exceptions/EmptyOrderException';
import { InMemoryOrderRepository } from '@modules/Orders/Infrastructure/Persistence/InMemoryOrderRepository';

test('placing an order stages it and hands back its id', async () =>
{
    const orders = new InMemoryOrderRepository();
    const handler = new PlaceOrderHandler(orders);

    const orderId = await handler.handle(new PlaceOrderAction(7, [{ sku: 'MUG-RED', quantity: 2, unitPrice: 850 }]));

    expect(orders.staged.map((order) => order.getId())).toEqual([orderId]);
    expect(orders.staged[0]?.total().getValue()).toBe(1700);
});

test('an order with no lines is refused, and nothing is staged', async () =>
{
    const orders = new InMemoryOrderRepository();

    await expect(new PlaceOrderHandler(orders).handle(new PlaceOrderAction(7, []))).rejects.toBeInstanceOf(EmptyOrderException);
    expect(orders.staged).toEqual([]);
});
```

- **The test's entities take their ids from the app.** Nothing public gives an entity an id after it is built, so an in-memory repository cannot fill a pending id the way a commit does: entities a test builds use `Identity.uuid()`, as `Order.place()` does, or `Identity.of(id)`. A pending id's `getId()` throws ([The domain model](./domain-model.md)).
- **Nothing is delivered.** With no application booted no listener can exist, so `dispatch()` delivers to nobody, and `commit({ events })` does nothing, a declared function going uncalled. `queue()` likewise queues nowhere. Assert what the handler staged, and what its aggregates recorded with `pullDomainEvents()` ([Events — Testing](../events/testing.md)).
- **`afterCommit()` and `transactional()` need more.** `afterCommit()` is refused outside a scope, and `transactional()` needs the Database module booted, so a handler that uses either is tested through the booted app, by a request or a console command, each of which runs in a scope of its own.
- **Inside a request scope, compare an entity's `Map` or `Set` through a copy.** There, a `Map` or a `Set` an entity holds is its request's own, and Bun's `toEqual()` does not see its entries. Compare a plain copy, made with `copyOf()` from `voltis/database`, or compare its entries. A copy keeps a `Set`'s members and a `Map`'s keys as they are, so a copy of a `Set` of entities, or of a `Map` keyed by them, still holds the request's own entities; a `Map` holding entities as values is refused with `UncopyableEntityError`:

  ```typescript
  // Illustrative — assumes a Team entity whose getMembers() returns its Set of member names
  expect(copyOf(team.getMembers())).toEqual(new Set(['ann']));
  expect([...team.getMembers()]).toEqual(['ann']);
  ```

  Outside any scope, an entity holds a plain collection, and `toEqual()` compares it as one.

Userland testing helpers, such as a way to run a test in a request scope over a fake database, are planned (*Not yet implemented*): the framework has no `voltis/testing` import path.

---

## What to watch

- **The commit methods' names are taken.** A method of your own called `commit`, `transactional`, `discard`, `afterCommit`, `clear` or `dispatch` replaces the base's for that class. A new app's `tsconfig.json` sets `noImplicitOverride`, so a cart service's own `clear()` fails to compile until it is marked `override` (TS4114), and one that takes an argument, `clear(key: string)`, does not type-check against the base at all. Name the method for what it does instead — `empty()`, `removeItem(key)` — and keep the base's.

  ```typescript
  // Illustrative — a service whose own clear() hides the base's
  export class CartService extends Service
  {
      private readonly items: string[] = [];

      public clear(): void   // does not compile: TS4114, it needs `override`
      {
          this.items.length = 0;
      }
  }
  ```

- **A callback queued after the last commit never runs.** `afterCommit()` waits for the next commit; queue it before the commit that should carry it. The request-end report warns when a scope completes with callbacks still waiting, and inside `transactional()` one that no commit takes is dropped at the COMMIT, with a warning. For work after a whole transaction, use its `afterCommit` option.
- **Committing in a middleware after `next()` writes what a failed action staged.** A `Middleware` can call `this.commit()` once `await next()` returns, but when the controller's own exception handler renders a throw, `next()` still resolves normally, with the rendered error response, so the commit writes whatever the failed action staged. Commit where the work is done — in the controller action, the handler or the service — rather than around it ([Middleware — Committing from Middleware](./middleware.md#committing-from-middleware)):

  ```typescript
  // Illustrative — the shape to avoid
  public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
  {
      const response = await next();

      await this.commit();   // writes what the action staged, even when its controller's handler rendered a failure

      return response;
  }
  ```

- **Work that outlives its request, or its transaction, is refused.** A promise left running when the handler returns, or a timer set inside it, that later calls a commit method meets `scope-ended`. Work a transaction started and did not await meets [`TransactionSettledError`](../database/errors.md#transactionsettlederror) sooner, inside the request: once the transaction has begun to settle, it can no longer stage, unstage, discard, queue a callback or commit what belongs to that transaction, and the rows of a read it started are not tracked when they come back ([The unit of work — Work a settled transaction left running](../database/orm/unit-of-work.md#work-a-settled-transaction-left-running)). Await the work before the handler, the command or the transaction's `work` returns. Work meant to outlive its caller belongs in a [job](#jobs), which a worker runs on a `database` connection; on a `sync` connection a job still runs inside the call ([Connections and drivers](../queue/connections-and-drivers.md)).
- **`discard()` keeps the edits.** It drops what was staged, not the changes made to the objects, so a later `stage()` of one writes them, and the request-end report warns of them outside production. To drop the work on purpose, `discard()` and then `clear()`.

---

## Related

- [The unit of work](../database/orm/unit-of-work.md) — what a commit plans, its transaction shapes, its refusals and failures, and the request-end report.
- [The domain model](./domain-model.md) — the entities, value objects and events a handler builds and changes, and the domain's own errors.
- [Domain-driven design and MVC](../architecture/ddd-and-mvc.md) — where the application layer sits between a controller and the domain, and one request followed through every layer.
- [Events](../events/index.md) — `dispatch()`, listeners, subscribers and publishers, and the events a commit declares and releases.
- [Queueing](../queue/queueing.md) — `queue()`, its options, what a payload may hold, and the transactions a queued job stands or falls with.
- [Jobs](../queue/jobs.md) — writing the job class `queue()` takes: its payload, its context and its statics.
- [Aggregate repositories](../database/orm/aggregate-repositories.md) — the contracts handlers stage through, `AggregateRepositoryContract`, and read models.
- [Where state lives](../database/orm/where-state-lives.md) — request-owned objects, in-process commands and `container.runInScope()`.
- [Transactions](../database/transactions.md) — the transaction under `transactional()`: its options, retries, savepoints and hooks.
- [Errors — `UnitOfWorkUnavailableError`](../database/errors.md#unitofworkunavailableerror) — the reference entry for the refusals outside and after a scope.
- [Project structure — The shared bases](../getting-started/project-structure.md#the-shared-bases) — where the shared `Handler` and `Service` bases live in a new app.
- [Uncaught failures](../system/uncaught-failures.md) — what happens to a refusal from work that outlived its scope, which no handler sees.
