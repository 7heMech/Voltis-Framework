# Aggregate repositories

An aggregate repository hands out **aggregate roots**: domain objects built from a table's rows by its `toDomain()`, written back through its `toRow()`, and loaded and saved together with the **parts** they own. `OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts>` reads an `orders` row and its `order_lines` rows, and hands back one `Order` holding its `OrderLine`s; staging that order and calling `this.commit()` writes whatever changed in the order and its lines, in one go.

This is the ORM's second tier. A [table repository](./table-repositories.md) hands out the table's rows themselves, which is all a module with no business rules needs. An aggregate repository is for a module whose rules live in a domain model: an order needs at least one line, a quantity is a whole number of items, a cancelled order stays cancelled. The [domain model](../../core-concepts/domain-model.md) guards those rules, and the repository only maps between it and the tables, so the rules never depend on how the rows are stored. Both tiers stage and commit through the same [unit of work](./unit-of-work.md).

---

## The aggregate

An aggregate is a root and the parts it owns, changed as one. The root extends `AggregateRoot`, and is the one object outside code holds; its parts extend `Entity`, and are reached only through it. Here an `Order` owns its `OrderLine`s, and refers to its customer, who belongs to another module, by id:

```typescript
// modules/Orders/Infrastructure/Persistence/Schema/OrdersTable.ts
import { foreignId, table, text, timestamps, uuid } from 'voltis/database';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export const orders = table('orders', {
    id: uuid().primaryKey(),
    customerId: foreignId(() => users.id),
    status: text().oneOf(['placed', 'cancelled']),
    ...timestamps(),
}, { timestamps: true });
```

```typescript
// modules/Orders/Infrastructure/Persistence/Schema/OrderLinesTable.ts
import { integer, table, text, uuid } from 'voltis/database';
import { orders } from './OrdersTable';

export const orderLines = table('order_lines', {
    id: uuid().primaryKey(),
    orderId: uuid().references(() => orders.id),
    sku: text(),
    quantity: integer(),
    unitPrice: integer(),
});
```

The order's key is a uuid with no default: `Order.place()` gives each new order a UUIDv7 from `Identity.uuid()`, and `OrderLine.create()` does the same for each line. `Order.reconstitute()` rebuilds a stored order without re-checking its rules. Both entities, their value objects and their factories are taught on [Domain model](../../core-concepts/domain-model.md); this page is about the repository between them and the tables.

---

## Declaring the repository

A concrete aggregate repository extends the app's shared base, `@shared/Infrastructure/Persistence/AggregateRepository`, never the `voltis/database` class directly:

```typescript
// modules/Orders/Infrastructure/Persistence/OrderRepository.ts
import { ownsMany, parts } from 'voltis/database';
import type { InferInsert, InferRow } from 'voltis/database';

import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';
import { orderLines } from '@modules/Orders/Infrastructure/Persistence/Schema/OrderLinesTable';
import { orders } from '@modules/Orders/Infrastructure/Persistence/Schema/OrdersTable';

type OrderParts = { readonly lines: OrderLine[] };

export class OrderRepository
    extends AggregateRepository<typeof orders, Order, OrderParts>
    implements OrderRepositoryInterface
{
    protected readonly table = orders;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, Sku.reconstitute(row.sku), row.quantity, Money.reconstitute(row.unitPrice)),
            toRow: (line) => ({
                id: line.getId(),
                sku: line.getSku().getValue(),
                quantity: line.getQuantity(),
                unitPrice: line.getUnitPrice().getValue(),
            }),
        }),
    });

    public async findForCustomer(customerId: number): Promise<readonly Order[]>
    {
        return await this.query().where(orders.customerId.eq(customerId)).latest().get();
    }

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.customerId, row.status, orderParts.lines);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return {
            id: order.getId(),
            customerId: order.getCustomerId(),
            status: order.getStatus(),
        };
    }
}
```

What each part of the declaration does:

- **The generics are the table, the root and the root's parts.** `AggregateRepository<typeof orders, Order, OrderParts>`: the root must extend `AggregateRoot`, so a part, which extends `Entity`, cannot have a repository of its own. The third generic is the object `toDomain()` receives its parts in. A root with no parts leaves out both the third generic and the `parts` field.
- **`table`, `toDomain()` and `toRow()` implement the base's abstract members**, so a forgotten mapping is a compile error, and none of them takes `override`. `parts` replaces a member the base declares with a value, so under the template's `noImplicitOverride` it needs `override`, as `duplicates` and `notFoundError()` do.
- **`findForCustomer()` is a custom finder over `query()`**, which hands back roots, with their parts, exactly as the built-in finders do.

A subclass declares `table`, `parts`, `duplicates`, `notFoundError()`, `toDomain()` and `toRow()`, and writes its own finders with `query()`, or with `connection` and `writeConnection` for a builder read the unit of work does not track or a write run at once. Every other protected member it inherits is the framework's own.

### `toDomain()` — from the row to the root

`toDomain(row, parts)` receives the stored row, typed `InferRow<typeof orders>`, and the root's parts, already built, and returns the root. It builds the root through the entity's `reconstitute()`, never `create()` or a domain verb such as `place()`: the row was accepted when it was stored, so its rules are not checked again, and no domain event is recorded.

Annotate the `parts` parameter yourself (`orderParts: OrderParts`): TypeScript does not infer a method's parameters from the base class.

### `toRow()` — from the root to the row

`toRow(root)` returns `InferInsert<typeof orders>`: the columns the root writes, by the property names the table declares them under. Each commit compares what it returns with the root's snapshot — what it returned when the root was loaded, or at the root's last commit — and writes the columns that differ.

- **The key.** The `orders` key is a uuid with no default, so `InferInsert` asks for `id`, and `toRow()` gives it with `getId()`. Over a one-column key the unit of work writes the entity's assigned id into the key column whatever the mapping returns there. Over a composite key, `toRow()` returns the key cells.
- **A key the database fills.** A key column with a default — a `serial`, a `.default(...)`, an identity declared with `generation: 'by default'` — is optional in `InferInsert`, and one the database always generates — an identity generated always, as `idPrimaryKey()` declares, or a generated column — is absent from it, so `toRow()` leaves either out. An entity whose id is pending takes the key the database gives its row. Over a column with a default, an assigned id is written as it is; over a key the database always generates, a new entity that already holds an id is refused with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`carries-generated-key`), a root at its `stage()` call and a part when the commit is planned.
- **Only declared columns.** A property the table does not declare is refused with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror) whenever the unit of work reads the mapping: when a loaded root is tracked, so the read that loads it fails, and at every commit that plans it. A misspelt column fails at the mapping's first use, not only when its value changes. Returning a `reference` property from `OrderRepository.toRow()`, on a table that declares no such column, is refused when the first order loads:

  ```
  The repository 'OrderRepository' cannot work as declared: the mapping of an entity of class 'Order' (table 'orders') returns 'reference', which its table does not declare as a column. Return only the table's declared columns from toRow(), by the property names the table declares them under.
  ```

- **Keep it pure.** `toRow()` runs when a loaded root is first tracked in a request, for its snapshot; when a commit plans the root, more than once for a root already tracked; and when the request ends, where the request-end report compares tracked objects with their snapshots — outside production by default ([Unit of work](./unit-of-work.md)). It reads the root and returns a new object, and does nothing else.
- **Leave out a versioned table's version column.** Commits move the version themselves. A new entity whose mapping returns it, whatever the value, is refused with [`ImmutableColumnChangedError`](../errors.md#immutablecolumnchangederror) at its commit, and a loaded one at any commit that plans it while the value its mapping returns differs from the version the unit of work recorded for it: at once when the value never matched the stored version, or once a commit has moved the version on ([Optimistic locking](./optimistic-locking.md)).

---

## Parts

### `ownsMany()` and `ownsOne()`

`parts(ownerTable, { … })` declares the parts a root owns, by name, each with `ownsMany()` (the owner holds an array of them) or `ownsOne()` (it holds one, or `null`). It is typed against the repository's third generic, so a part that is missing, extra or of the wrong type, one that reads another root, or a `parts()` declaration over another table than the repository's own, does not compile.

Each part's declaration takes:

| Key | What it is |
|---|---|
| `via` | The part table's foreign key to its owner's key (`orderLines.orderId`). The framework fills it. |
| `children(owner)` | The parts the owner holds now: an array for `ownsMany()`, the part or `null` for `ownsOne()`. |
| `toDomain(row, parts)` | Builds one part from its row, through its `reconstitute()`, and from its own parts when it has any. |
| `toRow(part)` | The part's write shape, without `via`. |
| `parts` | The part's own parts, declared the same way. Optional. |

In a field initialiser, annotate the owner parameter of `children` (`(order: Order) => …`). Left bare it is typed `never`, and the declaration does not compile. `toDomain` and `toRow` need no annotation: they are typed from the part table and from what `toDomain` returns.

An `ownsOne()` part is one the owner holds one of, or none. Here an order owns at most one delivery note, on a table whose `order_id` is unique:

```typescript
// Illustrative — assumes a delivery_notes table and a DeliveryNote part, which Order holds
deliveryNote: ownsOne(deliveryNotes, {
    via: deliveryNotes.orderId,
    children: (order: Order) => order.getDeliveryNote(),
    toDomain: (row) => DeliveryNote.reconstitute(row.id, row.instructions),
    toRow: (note) => ({ id: note.getId(), instructions: note.getInstructions() }),
}),
```

Its `children` returns the part or `null`. One that returns a list is a compile error on `children`, in words:

```
ownsOne() holds one part or none: return that part, or null, from children(), or declare the part with ownsMany()
```

### Nested parts

A part can own parts of its own, declared under its `parts` key. Its `toDomain` then receives them as its second argument, typed from that declaration:

```typescript
// Illustrative — assumes an order_line_discounts table and a LineDiscount part, which OrderLine holds
lines: ownsMany(orderLines, {
    via: orderLines.orderId,
    children: (order: Order) => order.getLines(),
    toDomain: (row, lineParts) => OrderLine.reconstitute(
        row.id, Sku.reconstitute(row.sku), row.quantity, Money.reconstitute(row.unitPrice), lineParts.discounts
    ),
    toRow: (line) => ({
        id: line.getId(),
        sku: line.getSku().getValue(),
        quantity: line.getQuantity(),
        unitPrice: line.getUnitPrice().getValue(),
    }),
    parts: {
        discounts: ownsMany(orderLineDiscounts, {
            via: orderLineDiscounts.orderLineId,
            children: (line: OrderLine) => line.getDiscounts(),
            toDomain: (row) => LineDiscount.reconstitute(row.id, row.percentage),
            toRow: (discount) => ({ id: discount.getId(), percentage: discount.getPercentage() }),
        }),
    },
}),
```

Loading, writing and removal, described below, run the same way at every level.

### How parts load

Parts load with their roots, always: there is no lazy loading, and no way to load a root without its parts. For each declared part, at each level, a read sends one query over all the owners it read at that level at once (`via` in the owners' keys), ordered by the part's primary key, on the roots' connection and side. `toDomain()` therefore receives an `ownsMany()` part's list in key order. `findForCustomer(7)` sends:

```sql
select "orders"."id" as "c0", … from "orders" where "orders"."customer_id" = $1 order by "orders"."created_at" desc
select "order_lines"."id" as "c0", … from "order_lines" where "order_lines"."order_id" = any($1) order by "order_lines"."id" asc
```

- **A level with no owners sends no query.** A read that finds no orders sends only its own SELECT.
- **A query, `findMany()` or `all()` that hands back roots the request already holds still sends their part queries,** and builds nothing from them: inside a request, a root read twice is the same object, holding the parts it holds, as a row read twice keeps its values. `find()` and `findOrFail()` answer a root the request holds from the request itself, and send no SQL, unless the read's view leaves it out: a retired root under a view that leaves retired roots out, or a live one under `onlyTrashed()`.
- **Inside a request, each part is tracked like a root,** so a part the request already holds comes back as that object. Outside any request scope, a read builds whole aggregates every time, untracked, and they cannot be staged.
- **Retired parts never load.** A part table with the `softDeletes` option is read through the query builder's live-row filter, even when the root itself is read through `withTrashed()` ([Soft deletes](./soft-deletes.md)).
- **An `ownsOne()` part with several rows for one owner is refused** with `RepositoryDefinitionError` at a read that builds that owner, naming the fix:

  ```
  The repository 'OrderRepository' cannot work as declared: the part 'deliveryNote' is declared with ownsOne(), but one owner has 2 rows in table 'delivery_notes'. Declare it with ownsMany(), or give its via column 'orderId' a unique constraint.
  ```

  A read that hands back an owner the request already holds builds nothing, so it does not check.

### How parts are written — membership

Parts are never staged on their own: the repository's verbs take the root, and staging the root writes its parts. A commit compares, **by identity**, the parts the root holds now with those it held when it was loaded, or after its last commit:

- **a part object the unit of work does not track is new,** and gets an INSERT, its `via` column filled with the owner's key;
- **a tracked part the owner held already is compared with its snapshot,** and gets an UPDATE when a column changed;
- **a part the owner held but holds no longer is removed:** deleted, its own parts first, or retired, its own parts left as they are, when the part's table has the `softDeletes` option.

So a reorder writes nothing, and a new object equal in value to a stored part is a new part: the old row is removed and the new one inserted, with a key of its own.

When an owner's parts changed and its own columns did not — a root's, or a part's that has parts of its own — the owner's row still gets an UPDATE when its table has the `timestamps` option (its update time is stamped) or a `versionColumn` (its version is moved on and checked). With neither, only the parts are written. Adding a line to a loaded order:

```typescript
// Illustrative — inside a handler injecting OrderRepositoryInterface as this.orders, with the Orders entities above
const order = await this.orders.findOrFail(orderId);

order.addLine(OrderLine.create(Sku.create('PEN-1'), 3, Money.create(150)));
this.orders.stage(order);

await this.commit();
```

```sql
insert into "order_lines" ("id", "sku", "quantity", "unit_price", "order_id") values ($1, $2, $3, $4, $5) returning …
update "orders" set "updated_at" = $1 where "orders"."id" = $2
```

A part's writes take its own table's options: its INSERT and UPDATE are stamped when the part's table has the `timestamps` option, and a versioned part table's version is moved on and checked like any row's ([Timestamps](./timestamps.md), [Optimistic locking](./optimistic-locking.md)).

### The `via` column is the framework's

A part's `toRow` is typed without its `via` column, and a `via` value it returns anyway is dropped. The framework fills it from the owner's key on INSERT, so a part never changes owner through `via`.

### A part belongs to one owner

A part object is written where it was loaded. One held by two owners in a commit, held twice by one owner, held by a new owner while it is tracked, or held where it was not loaded — moved to another order, or to another of its owner's parts — is refused with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`part-owned-elsewhere`) when the commit is planned, before any SQL. Moving a line from one loaded order to another:

```typescript
// Illustrative — moveLine() is not part of the Orders example; it takes a line out of one order's list
const from = await this.orders.findOrFail(fromOrderId);
const to = await this.orders.findOrFail(toOrderId);

to.addLine(from.moveLine(lineId));
this.orders.stage(from);
this.orders.stage(to);

await this.commit();   // refused: the line was loaded as a part of the other order
```

```
The unit of work cannot write an entity of class 'OrderLine' (table 'order_lines') as a part where it is now held: it was loaded as a part of another owner, or of another of its owner's parts, or this commit already writes it as a part. A part belongs to one owner: remove it from the owner that holds it, and give the new owner a new part instead.
```

To move a part, remove it from its owner and give the new owner a new part with the same values. On a part table with a unique column those values repeat, do it in two commits ([What to watch](#what-to-watch)).

### Removing a root

How `remove()` and `hardDelete()` treat a root's parts depends on the root's table:

- **On a table without the `softDeletes` option, `remove()` deletes the aggregate.** The commit deletes every part row whose `via` holds the root's key, at every level — rows added since the load and retired rows included — deepest parts first, then the root. It does not rely on `ON DELETE CASCADE`. Once the commit stands, the root's tracked parts stop being tracked.

  ```sql
  delete from "order_lines" where "order_lines"."order_id" = any($1)
  delete from "orders" where "orders"."id" = any($1)
  ```

- **On a table with the `softDeletes` option, `remove()` retires the root alone** and leaves its parts as they are, so `restore()` brings the aggregate back whole.
- **`hardDelete()` deletes the aggregate on any table,** as `remove()` does on a table without soft deletes.

[Soft deletes](./soft-deletes.md) covers retiring, restoring and the trashed views.

---

## New roots and their keys

`PlaceOrderHandler` places an order and stages it:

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

The order's id is assigned when it is placed, so its parts' `via` cells are known when the commit is planned. The commit sends the owner's INSERT, then its parts', in one transaction:

```sql
insert into "orders" ("id", "customer_id", "status", "created_at", "updated_at") values ($1, $2, $3, $4, $5) returning …
insert into "order_lines" ("id", "sku", "quantity", "unit_price", "order_id") values ($1, $2, $3, $4, $5), ($6, $7, $8, $9, $10) returning …
```

A root or a part whose id is pending (`Identity.pending()`, on a key the database fills) is inserted without a key and takes the key the database gave its row once the INSERT stands; a rollback that undoes the INSERT puts its id back to pending. A new owner's parts are new too, and are inserted after it: when the owner's id is pending, their INSERTs are built during the commit from the key the owner's INSERT returned, and a retried attempt builds them again from the key its own INSERT returned.

A new object the database cannot hand a key to is refused with `RepositoryDefinitionError` before any SQL, with the fix in the message — a root at its staging call when it does not extend `Entity`, and otherwise when the commit is planned:

- an object that does not extend `Entity`, on a table whose key the database generates;
- an entity whose id is pending over a composite key;
- an entity whose id is pending over a key column not read as a string or a number;
- an entity whose id is pending over a key column the database does not fill.

`orders.id` has no default, so an order made with `Identity.pending()` is refused:

```
The repository 'OrderRepository' cannot work as declared: an entity of class 'Order' (table 'orders') is new with a pending id, but the database does not fill its key column 'id': it is neither generated nor given a default, so the row would have no key. Assign the entity's id when it is created, or give the key column a default.
```

[Domain model](../../core-concepts/domain-model.md) covers `Identity.uuid()`, `Identity.pending()` and `Identity.of()`.

### After the commit

An aggregate's entities are the source of their own values. After a commit they keep what they held: an inserted entity takes only its pending id, and no entity takes the values the commit wrote itself — the stamped times, the soft-delete column, the moved version. A table repository's row takes all of these; an entity does not. After an INSERT the unit of work holds what the mapping returned, with the stored key and, on a versioned table, the stored version, so a value a trigger or a column default put in the row is not read back, and the next commit writes a column only when the mapping's value for it changes.

---

## Reads

An aggregate repository has the finders a table repository has — `find()`, `findOrFail()`, `findMany()`, `all()` — and `query()`, with its filters, ordering, row locks and pagination, each handing back roots with their parts ([Table repositories](./table-repositories.md)). A row lock locks the root rows only: the parts load in SELECTs of their own, with no locking clause, so writers stay serialised only while each locks the root before it changes the root's parts. The repository has no relations: no `with()`, no `load()`, no relation filters, since an aggregate loads whole through its parts. On its query, and on the query a scope applied with `pipe()` hands back ([Table repositories — Writing your own finders](./table-repositories.md#writing-your-own-finders)), `with()`, `whereHas()` and `whereDoesntHave()` are compile errors, and refused with [`QueryBuildError`](../errors.md#querybuilderror) should a call reach one:

```
The query cannot be built: with() loads relations, which only a table repository declares; an aggregate loads whole, through its parts
```

**Reads go to the write side unless pinned.** An aggregate is loaded to be changed, and a lagging replica could let a rule pass on data a write has already overtaken, so an aggregate repository reads from the write side of its connection. Pin a read to the replica with `.read` on the repository, `this.read.query()` in a custom finder, where replica lag is acceptable. Inside a transaction on the connection, every read runs in that transaction, as every statement does ([Read/write splitting](../read-write-splitting.md)). Parts load on the same side as their root. A table repository routes its reads as the connection does.

**Every root and part belongs to its request.** The roots and parts a repository hands out inside a request, and every entity constructed inside a request, are usable only in that request: another request's object is refused, at every repository verb and at every read and write of its properties, with [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror). An entity built outside any request belongs to none, and staging it is refused with `UntrackedRowError` (`not-request-owned`). An entity's methods and accessors check the entity they run on, but a function held in one of its fields still reads its `#private` fields unchecked, so keep entity fields TypeScript-private. To hand an aggregate's data to a cache or to later work, copy it into a DTO while the request runs: `copyOf()` copies a row, and refuses an entity with [`UncopyableEntityError`](../errors.md#uncopyableentityerror). [Where state lives](./where-state-lives.md) covers the guarantee and its limits.

---

## Duplicates

A root's unique keys are translated into the application's own error exactly as a table repository's are, with `duplicateOf()` in `protected override readonly duplicates` ([Table repositories — Duplicate keys](./table-repositories.md#duplicate-keys--duplicateof)). The translator receives the root: annotate its parameter with the root's type, `(order: Order) => …`.

Parts take no translations. A new part's INSERT that meets a stored primary key is refused with `UntrackedRowError` (`primary-key-collision`) when the database reports the collision under the key name the part table declares, `order_lines_pkey` here, as for a table repository's row ([Table repositories](./table-repositories.md)); any other unique violation on a part table propagates as [`UniqueViolationError`](../errors.md#uniqueviolationerror).

---

## The contract

Handlers do not depend on the repository class. A module declares its repository's contract in its `Application/Contracts/`, extending `AggregateRepositoryContract` from `voltis/application`, and adds only its own finders:

```typescript
// modules/Orders/Application/Contracts/OrderRepositoryInterface.ts
import type { AggregateRepositoryContract } from 'voltis/application';
import type { Order } from '@modules/Orders/Domain/Entities/Order';

export interface OrderRepositoryInterface extends AggregateRepositoryContract<Order>
{
    findForCustomer(customerId: number): Promise<readonly Order[]>;
}
```

- **What it holds:** `find()`, `findOrFail()`, `findMany()`, `stage()`, `remove()` and `unstage()`, in terms of the root and its key.
- **Nothing is restated.** Every `AggregateRepository` implements `AggregateRepositoryContract`, keyed by its table's primary key, so `OrderRepository` satisfies the contract by writing only `findForCustomer()`. Declaring `implements OrderRepositoryInterface` on the repository has the compiler check that it does.
- **The key type** defaults to the root's id type, `string` for an `Order`. A composite key passes its key object as the second type argument.
- **`AggregateRepositoryContract` is exported, type-only, from `voltis/application` alone,** since the contracts that extend it belong to the Application layer.
- **Left out on purpose:** `all()` and `query()`, since a screen reads through a read model ([Keep aggregates small](#keep-aggregates-small)); `hardDelete()`; the verbs a table's options add, `restore()`, `versionOf()` and `expectVersion()`; and the `withTrashed()`, `onlyTrashed()`, `.read` and `.write` views. A contract that needs one declares it, in the repository's own signature.

**Declare an option's verb only when the table has the option.** On a repository whose table lacks the option, `restore()`, `versionOf()` and `expectVersion()` are compile errors, but that check does not reach through a contract. `stock_items` has the `versionColumn` option, so its contract can carry the version round trip:

```typescript
// modules/Catalogue/Application/Contracts/StockItemRepositoryInterface.ts
import type { AggregateRepositoryContract } from 'voltis/application';
import type { StockItem } from '@modules/Catalogue/Domain/Entities/StockItem';

export interface StockItemRepositoryInterface extends AggregateRepositoryContract<StockItem>
{
    versionOf(item: StockItem): string;
    expectVersion(item: StockItem, expectedVersion: number | bigint | string): void;
}
```

Declaring `restore(order: Order): void` on `OrderRepositoryInterface` compiles too — `OrderRepository` still satisfies the contract — but `orders` has no `softDeletes` option, so the call is refused at run time with `QueryBuildError`:

```
The query cannot be built: restore() works on retired rows, and table 'orders' declares no softDeletes option, so none of its rows is ever retired
```

The module's service provider binds the contract to the repository, by name, and the container injects the repository wherever a constructor asks for the contract, as `PlaceOrderHandler`'s does:

```typescript
// modules/Orders/Infrastructure/Providers/OrdersServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { OrderRepository } from '@modules/Orders/Infrastructure/Persistence/OrderRepository';
import { OrderSummaryReadModel } from '@modules/Orders/Infrastructure/Persistence/OrderSummaryReadModel';

export class OrdersServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('OrderRepositoryInterface', OrderRepository);
        container.bind('OrderSummaryReadModelInterface', OrderSummaryReadModel);
    }
}
```

Why contracts live in the Application layer, and how modules share them, is on [Module structure](../../architecture/module-structure.md); binding is on [Service providers](../../core-concepts/service-providers.md). Because the handler depends only on the contract, a unit test can hand it an in-memory implementation and run it with no database ([Application layer](../../core-concepts/application-layer.md)).

---

## Declaration checks

An aggregate repository's declarations are checked at its first use — its first read or staging call — before any SQL, so a misdeclared repository fails on a read that finds no rows, or that runs outside any request scope. Each is refused with `RepositoryDefinitionError`, whose message names the fix, and the part when the check is a part's. Among the checks:

- **a root table with no primary key,** since a repository finds, tracks and writes rows by their key;
- **parts declared over another table than the repository's own.** The types refuse this first; the check catches a type that was widened;
- **an owner whose table has no one-column primary key**, since a part's `via` points at its owner's key;
- **a `via` column that is not a column of the part's own table**, or that is nullable, since a part always has an owner;
- **a `via` column with no foreign key to its owner's key**, or one declared DEFERRABLE INITIALLY DEFERRED, since the commit orders a part's writes after its owner's by that foreign key;
- **a part table with no primary key of its own**, or one whose key includes the `via` column;
- **a part table on another connection than its owner's**, since an aggregate is written in one transaction on one connection;
- **a `duplicateOf()` translation a table repository would refuse,** such as one naming columns no unique key of the table covers ([Table repositories](./table-repositories.md)).

The `ownsOne()` cardinality is checked later, at a read that builds the owner ([How parts load](#how-parts-load)).

---

## Generating one

`create:repository --aggregate` writes an aggregate repository over the shared base, mapping rows to the root named after it:

```bash
bun voltis create:repository Order --module=Orders --table=orders --aggregate
```

The file maps `orders` rows to `Order`, imported from the module's `Domain/Entities/`, with `toDomain()` and `toRow()` stubs that throw under their TODOs and a comment on declaring parts. Its next steps lead to the root, if its file does not exist yet, the mapping, the contract in `Application/Contracts/` and its binding, and injecting the contract where orders are loaded and changed. `--aggregate` cannot be combined with `--shared`, since an aggregate belongs to a module. [Generators](../../console/generators.md) has the output, the next steps and the refusals in full.

Generators for tier 2's other files — actions and queries with their handlers, contracts, read models, DTOs and domain files — are *Not yet implemented*.

---

## One aggregate per transaction

A common guideline for domain models is that one transaction changes one aggregate. The framework never checks it: staging several aggregates into one `commit()` is legal, and is a valid choice.

**Why the guideline exists.** An aggregate is a consistency boundary: its root guards every rule that spans its parts, and nothing outside it should need to change in the same breath. Smaller transactions also lock fewer rows for less time, so concurrent requests collide less.

**When breaking it is reasonable.** When two changes must stand or fall together and there is nothing yet to carry the second change reliably after the first — no messaging, no outbox — one commit over both is the honest choice.

An order that reserves stock shows each way. `StockItem` is an aggregate of a `Catalogue` module, keyed by its SKU. Its table has the `versionColumn` option, so of two requests that loaded the same stock item, only the first to commit changes it: the other's commit fails with [`StaleEntityError`](../errors.md#staleentityerror) rather than overwrite it ([Optimistic locking](./optimistic-locking.md)):

```typescript
// modules/Catalogue/Infrastructure/Persistence/Schema/StockItemsTable.ts
import { integer, table, text } from 'voltis/database';

export const stockItems = table('stock_items', {
    sku: text().primaryKey(),
    available: integer(),
    version: integer().default(1),
}, { versionColumn: true });
```

`StockItem` is an `AggregateRoot<string>` with no parts, whose `reserve()` refuses more than is available with `InsufficientStockException`, a domain exception; a SKU with no stock row is refused with `UnknownSkuException`, an application one ([Domain and application exceptions](../../core-concepts/domain-exceptions.md)). `StockItemRepository` maps it with a `toDomain()` and a `toRow()` that leaves the version out, and `CatalogueServiceProvider` binds it to `StockItemRepositoryInterface`, the contract shown under [The contract](#the-contract). Other modules change stock through `Catalogue`'s application service, which changes and stages the stock items and leaves the commit to its caller:

```typescript
// modules/Catalogue/Application/Services/StockReservations.ts
import { Service } from '@shared/Application/Services/Service';
import type { StockItemRepositoryInterface } from '@modules/Catalogue/Application/Contracts/StockItemRepositoryInterface';
import { UnknownSkuException } from '@modules/Catalogue/Application/Exceptions/UnknownSkuException';

/** One SKU and how many of it to reserve. */
export type StockRequest = {
    readonly sku: string;
    readonly quantity: number;
};

export class StockReservations extends Service
{
    public constructor(private readonly stockItems: StockItemRepositoryInterface)
    {
        super();
    }

    public async reserve(requests: readonly StockRequest[]): Promise<void>
    {
        const items = await this.stockItems.findMany(requests.map((request) => request.sku));

        for (const request of requests)
        {
            const item = items.find((candidate) => candidate.getId() === request.sku);

            if (item === undefined)
            {
                // the catalogue holds no stock row for this SKU
                throw new UnknownSkuException(request.sku);
            }

            item.reserve(request.quantity);   // refuses more than is available
            this.stockItems.stage(item);
        }
    }
}
```

**Several aggregates in one commit.** The handler reserves the stock and places the order, then commits once. A commit writes everything its scope's unit of work staged, whoever staged it, in one transaction, so the order, its lines and the stock stand or fall together: a reservation the stock refuses throws before anything is written, and a `StaleEntityError` rolls back the order with it.

```typescript
// Illustrative — PlaceOrderHandler, also injecting StockReservations as this.stock
public async handle(action: PlaceOrderAction): Promise<string>
{
    const lines = action.lines.map((line) => OrderLine.create(Sku.create(line.sku), line.quantity, Money.create(line.unitPrice)));
    const order = Order.place(action.customerId, lines);

    await this.stock.reserve(action.lines);   // changes and stages the stock items
    this.orders.stage(order);

    await this.commit();                      // the order, its lines and the stock, in one transaction

    return order.getId();
}
```

**One aggregate per commit.** The handler commits the order first, then the stock. Each transaction is smaller, but the two can part: when the reservation fails, the order already stands, and the stock items reserved before the refusal are changed and staged, so the next commit would write them. The handler must put that right itself: drop the half-made reservations with `this.discard()`, then cancel the order, stage it and commit, then call `this.clear()` once that commit stands. Otherwise, when the request completes, the request-end report (outside production by default) counts the reserved stock items, still edited in memory, as changed but never staged ([`discard()` and `clear()`](./unit-of-work.md#discard-and-clear)).

```typescript
// Illustrative — PlaceOrderHandler, also injecting StockReservations as this.stock
this.orders.stage(order);
await this.commit();                      // the order stands

await this.stock.reserve(action.lines);
await this.commit();                      // the stock, in a commit of its own
```

Either way, one commit writes through one connection: aggregates whose tables are on different connections cannot share a commit, and are refused with [`CommitSpansConnectionsError`](../errors.md#commitspansconnectionserror) before any SQL.

The event-driven route — the order records an event, and the stock reacts to it in a commit of its own — needs no call of its own: `Order.place()` records `OrderPlaced`, and the commit that writes the order releases it to its listeners once that commit stands ([Events — Domain events](../../events/domain-events.md)).

---

## Keep aggregates small

- **Parts are for bounded collections.** An order's lines are a handful. Anything that grows without limit — a customer's orders, a product's reviews — is an aggregate of its own, referred to by id, as an order refers to its customer.
- **There is no partial loading.** A root guards rules that span all its parts, such as an order's total, so it is loaded whole, every time; a root with some parts missing could pass a rule its stored parts break. A commit writes only the parts the root holds against those it was loaded with, so a part row never loaded is never touched by a save; only deleting the root — `remove()` on a table without the `softDeletes` option, or `hardDelete()` — deletes every part row.
- **Actions load aggregates; screens read through read models.** A list of a customer's orders does not need every line of every order as entities. Its query handler reads through a read model, a contract the Application layer declares and Infrastructure implements, often with one builder query that loads and tracks nothing:

```typescript
// modules/Orders/Infrastructure/Persistence/OrderSummaryReadModel.ts
import { count, db } from 'voltis/database';

import type { OrderSummaryDTO } from '@modules/Orders/Application/DTOs/OrderSummaryDTO';
import type { OrderSummaryReadModelInterface } from '@modules/Orders/Application/Contracts/OrderSummaryReadModelInterface';
import { orderLines } from '@modules/Orders/Infrastructure/Persistence/Schema/OrderLinesTable';
import { orders } from '@modules/Orders/Infrastructure/Persistence/Schema/OrdersTable';

export class OrderSummaryReadModel implements OrderSummaryReadModelInterface
{
    public async forCustomer(customerId: number): Promise<readonly OrderSummaryDTO[]>
    {
        const rows = await db().from(orders)
            .leftJoin(orderLines, orderLines.orderId.eq(orders.id))
            .select(orders.id, orders.status, orders.createdAt, count(orderLines.id).as('lineCount'))
            .where(orders.customerId.eq(customerId))
            .groupBy(orders.id)
            .orderBy(orders.createdAt.desc())
            .get();

        return rows.map((row) => ({
            id: row.id,
            status: row.status,
            lineCount: row.lineCount,
            placedAt: row.createdAt.toIso(),
        }));
    }
}
```

[Working at scale](./working-at-scale.md) covers what each kind of read costs.

---

## Further reading

The example app's `Calendar` module (`apps/example-app/modules/Calendar/`) is a working tier-2 module: `CalendarEvent`, an aggregate root with a UUIDv7 id and value objects, persisted by `CalendarEventRepository` over a uuid-keyed `calendar_events` table with the `timestamps` option, behind `CalendarEventRepositoryInterface` in `Application/Contracts/`, bound in `CalendarServiceProvider`, and staged and committed by `CreateEventHandler`.

---

## What to watch

- **An entity never sees the values a commit writes itself.** Stamped times, a moved version and the soft-delete column reach a table repository's row after its commit, never an entity. Read an aggregate's times through a read model, and its version through the repository's `versionOf()` ([Optimistic locking](./optimistic-locking.md)).
- **Replacing a part with an equal new one can collide with itself.** A commit sends its INSERTs before its DELETEs, so a new part that repeats a value the old part held in a unique column of the part table meets the old row, and the commit fails with `UniqueViolationError`. Change the existing part instead, or drop the old one in one commit and add the new one in the next.
- **A service that stages as it goes leaves its earlier changes staged when it throws partway.** The next commit writes them unless `discard()` drops them first.
- **`toRow()` runs far more often than once per save.** It runs whenever a loaded root is first tracked in a request, at every commit that plans the root, more than once per tracked root, and when the request ends, where the request-end report runs. Keep it pure and cheap.
- **The same row through two repositories is two objects.** An aggregate's root and parts are tracked under its repository, so a row read through a table repository and through an aggregate repository is two objects in one request. An aggregate's object given to another repository of its own table — a table repository over it, or another aggregate repository — is refused with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`tracked-elsewhere`), and given to a repository of another table with `other-table`, naming both tables; a table repository's `make()` row given to the aggregate repository is refused at the call the same way (`tracked-elsewhere`). A commit that would write the one row through both objects is refused before any SQL, with `UntrackedRowError` (`row-written-twice`).
- **An option's verb on a contract is checked only at run time.** See [The contract](#the-contract).
- **Re-reading held roots through a query is not free.** `findMany()`, `all()` and `query()` still send the part queries for an order the request holds, though they build nothing from them; `find()` and `findOrFail()` of a held order send nothing.
- **A large part collection loads in full with every root.** One part query per level is cheap per root and expensive per row: when a part list grows without limit, make it an aggregate of its own.

---

## Related

- [Table repositories](./table-repositories.md) — tier 1, the finders and repository queries both tiers share, and `duplicateOf()` in full.
- [Relations](./relations.md) — tier 1's relations, which an aggregate repository does not have: `with()`, `load()` and the relation filters, beside the parts a root owns.
- [Unit of work](./unit-of-work.md) — staging, `commit()` and its transaction shapes, the write order, and the report at a request's end.
- [Domain model](../../core-concepts/domain-model.md) — `AggregateRoot`, `Entity`, value objects, `Identity`, and `create()` beside `reconstitute()`.
- [Application layer](../../core-concepts/application-layer.md) — handlers and services, the commit methods, and testing a handler against an in-memory contract.
- [Module structure](../../architecture/module-structure.md) — why aggregates belong to one module, and why contracts live in the Application layer.
- [Events — Domain events](../../events/domain-events.md) — what a commit does with the events a root records.
- [Soft deletes](./soft-deletes.md) — `remove()`, `restore()` and `hardDelete()` on roots and parts.
- [Optimistic locking](./optimistic-locking.md) — the `versionColumn` option on a root, `versionOf()` and `expectVersion()` on a contract, and `StaleEntityError`.
- [Errors — `RepositoryDefinitionError`](../errors.md#repositorydefinitionerror) — the reference entry for the declaration and mapping refusals.
- [Building a module](./building-a-module.md) — a table promoted from a table repository to an aggregate repository, step by step, with what the promotion replaces.
