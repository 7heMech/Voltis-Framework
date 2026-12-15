# The domain model

`voltis/domain` holds the bases a module's domain layer is written with: `Entity` for objects known by their id, `AggregateRoot` for the entity outside code holds, `ValueObject` for immutable values, `DomainEvent` for something that happened, and `Identity` for how an entity gets its id. Together the classes you write over them — an `Order` and its `OrderLine`s, a `Sku`, a `Money`, an `OrderPlaced` — are the application's domain model: its business rules, in plain TypeScript, with no IO and nothing from the database.

The domain layer is the inside of a module. Application handlers build and change domain objects, an [aggregate repository](../database/orm/aggregate-repositories.md) maps them to rows and back, and the [domain exceptions](./domain-exceptions.md) they throw are mapped to HTTP responses by the interface layer's exception handlers. The Orders module from the ORM pages is the running example, used from a handler like this:

```typescript
// Illustrative — the Orders domain, used from PlaceOrderHandler
const line = OrderLine.create(Sku.create('MUG-1'), 2, Money.create(450));
const order = Order.place(customerId, [line]);

order.total().getValue();    // → 900, in pence
order.getId();               // → a UUIDv7, assigned at creation
order.pullDomainEvents();    // → [OrderPlaced]
```

---

## What `voltis/domain` exports

| Export | What it is |
|---|---|
| `Entity<IdType>` | The base for an object identified by its id rather than its values: `getId()`, `hasId()`, `equals()`. |
| `AggregateRoot<IdType>` | An `Entity` that heads an aggregate and records its domain events: `addDomainEvent()`, `pullDomainEvents()`. |
| `ValueObject<ValueType>` | The base for an immutable value with no identity: `getValue()`, `equals()`. |
| `DomainEvent` | The base for an event, stamped with `occurredAt`. |
| `Identity` | An entity's id as the entity is created: `Identity.of()`, `Identity.pending()`, `Identity.uuid()`. |
| `EntityKey` | The type of an entity's id: `string \| number`. |
| `DomainModelError`, `EntityIdentityNotAssignedError`, `InvalidEntityKeyError`, `DomainEventNotReleasedError` | The domain layer's own errors ([Errors](#errors)). |
| `InvalidEntityKeyReason` | The `reason` union of `InvalidEntityKeyError`. |

**Your classes extend the app's own bases, never `voltis/domain`'s directly.** A new app has one base per class in `shared/Domain/` — `@shared/Domain/Entity`, `@shared/Domain/AggregateRoot`, `@shared/Domain/ValueObject` and `@shared/Domain/DomainEvent` — each an empty subclass of the framework's, so behaviour every class of that kind should share has one home. The shared `AggregateRoot` extends `voltis/domain`'s `AggregateRoot` directly, not the shared `Entity`, so something added to `shared/Domain/Entity.ts` does not reach aggregate roots: add it to both. `Identity` is imported from `voltis/domain` itself.

---

## The domain model, rows and tables

Voltis does not need ORM model classes. The entities and value objects under a module's `Domain/` are the domain model — the M in MVC — while the `table()` declarations under `Infrastructure/Persistence/Schema/` describe the database ([Schema](../database/schema/index.md)). Nothing under a module is named `Model`, and a row is never a hand-written class: it is typed by its table's declaration (`InferRow<typeof orders>`).

Between the domain model and the tables sits the repository, in one of the ORM's tiers:

- **A [table repository](../database/orm/table-repositories.md)** hands out the table's rows themselves, as tracked objects. No domain class is involved: this is the default for code that is mostly reading and writing records.
- **An [aggregate repository](../database/orm/aggregate-repositories.md)** maps each row to an aggregate root through `toDomain()` and back through `toRow()`, with the parts the root owns. This is where the classes on this page meet the database.

Neither tier is the "real" one; a module chooses by how many rules its data carries. The domain classes never import either.

---

## `Identity` — how an entity gets its id

An entity is identified by one value, an `EntityKey`: a string (a UUID, a natural key) or a number (a serial or an identity column). A composite key stays a persistence concern, which the repository's mapping supplies. An entity is given its `Identity` when it is built, from one of its factories:

| Factory | Use it for |
|---|---|
| `Identity.uuid()` | A new entity on a uuid-keyed table. It holds a new UUIDv7, assigned at once, so `getId()` answers from creation. Version 7 ids sort by creation time, which keeps a primary-key index compact. |
| `Identity.pending()` | A new entity whose one-column key the database fills. The id stays unassigned until the commit that inserts the entity. |
| `Identity.of(id)` | An id known now: rebuilding a stored entity, or an id the app supplies. |

`isAssigned()` says whether an identity holds an id: `true` from `of()` and `uuid()`, `false` from `pending()`. The framework never changes an `Identity`: when a commit assigns a pending id, the entity takes a new one. Its constructor is private, so the factories are the only way to make one.

`Identity.of()` refuses an id no entity can be identified by, with [`InvalidEntityKeyError`](#invalidentitykeyerror):

- **A numeric id that is not a safe integer** (`reason: 'unsafe-integer'`): a fraction, `NaN`, `Infinity`, or a number past ±(2^53 − 1), where two different ids can collapse into one number. Use a string id for anything else.
- **A string id holding a lone surrogate** (`reason: 'lone-surrogate'`): half of a UTF-16 pair, which has no UTF-8 form, so no column can store it.

An empty string and `-0` are accepted.

### Pending ids

`Identity.pending()` serves a one-column key the database fills — an identity or generated column, a column with any default (a uuid default included), or the sequence behind `serial()` / `bigserial()` — read as a number or a string. When the commit that inserts the entity stands, the entity takes the key the database gave its row, so `getId()` answers straight after `await this.commit()`, inside `transactional()` too; if a rollback undoes that insert, the id goes back to pending.

A pending id over any other key — a composite key, a key column outside the integer, uuid and text types (or an integer one decoded as a `bigint`), or one the database does not fill — is refused at the commit, before any SQL, with [`RepositoryDefinitionError`](../database/errors.md#repositorydefinitionerror). The Orders tables key by uuid with no default, so `Order` and `OrderLine` use `Identity.uuid()`, and a handler can return the new id before anything is written. How a new entity is inserted is on [Aggregate repositories — New roots and their keys](../database/orm/aggregate-repositories.md#new-roots-and-their-keys).

---

## Entities

An entity is known by its id: two orders with the same lines are still two orders. `Entity`'s constructor is protected and takes an `Identity`; the framework supplies no factory. By convention a subclass makes its own constructor private and adds static factories:

- **`create()`, or a domain verb such as `place()`,** which checks the entity's rules, chooses its identity (`Identity.uuid()`, `Identity.pending()` or `Identity.of()`) and records its events;
- **`reconstitute()`,** which rebuilds a stored entity from its id and values with `Identity.of(id)`, re-checking no rule and recording no event. An aggregate repository's `toDomain()` calls it.

`OrderLine` is a part of the `Order` aggregate, and extends the shared `Entity`:

```typescript
// modules/Orders/Domain/Entities/OrderLine.ts
import { Identity } from 'voltis/domain';

import { Entity } from '@shared/Domain/Entity';
import { InvalidOrderLineException } from '@modules/Orders/Domain/Exceptions/InvalidOrderLineException';
import type { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import type { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';

// One line of an order: a part of the Order aggregate, reached only through it.
export class OrderLine extends Entity<string>
{
    private constructor(
        identity: Identity<string>,
        private readonly sku: Sku,
        private readonly quantity: number,
        private readonly unitPrice: Money,
    )
    {
        super(identity);
    }

    public static create(sku: Sku, quantity: number, unitPrice: Money): OrderLine
    {
        if (Number.isSafeInteger(quantity) === false || quantity < 1)
        {
            throw new InvalidOrderLineException(`a quantity of ${quantity} is not a whole number of items.`);
        }

        return new OrderLine(Identity.uuid(), sku, quantity, unitPrice);
    }

    public static reconstitute(id: string, sku: Sku, quantity: number, unitPrice: Money): OrderLine
    {
        return new OrderLine(Identity.of(id), sku, quantity, unitPrice);
    }

    public getSku(): Sku
    {
        return this.sku;
    }

    public getQuantity(): number
    {
        return this.quantity;
    }

    public getUnitPrice(): Money
    {
        return this.unitPrice;
    }

    public subtotal(): Money
    {
        return this.unitPrice.times(this.quantity);
    }
}
```

What every entity has:

- **`getId()`** returns the id. While the id is pending it throws [`EntityIdentityNotAssignedError`](#entityidentitynotassignederror), naming the entity's class, rather than hand back a placeholder.
- **`hasId()`** says whether the id is assigned yet: the check to make before `getId()` when it may be pending.
- **`equals(other)`** is `true` for the same object, and otherwise only when both are of the same class — compared by reference, so an instance of a subclass is not equal — and both ids are assigned and `===`. So `1` and `'1'` differ, two entities whose ids are both pending are equal only when they are one object, and no other field is compared. It is typed `equals(other: Entity<IdType>)`, so comparing an entity with one of another id type does not compile.

An entity has no JSON form of its own: `JSON.stringify()` writes its fields as they are, its identity's internals included, and an aggregate root's recorded events. Shape what a response shows through a [resource](./http/resources.md) or a DTO.

---

## Aggregate roots

An aggregate is a cluster of entities that change together under one set of rules. Its root is the one object outside code holds; the other entities, its parts (an order's lines), extend `Entity` and are reached only through it. `AggregateRoot` extends `Entity`, and adds the events the aggregate's changes raise:

```typescript
// modules/Orders/Domain/Entities/Order.ts
import { Identity } from 'voltis/domain';

import { AggregateRoot } from '@shared/Domain/AggregateRoot';
import { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';
import { EmptyOrderException } from '@modules/Orders/Domain/Exceptions/EmptyOrderException';
import type { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';

export type OrderStatus = 'placed' | 'cancelled';

// An order and the lines it owns. The customer is another module's, referred to by id.
export class Order extends AggregateRoot<string>
{
    private constructor(
        identity: Identity<string>,
        private readonly customerId: number,
        private status: OrderStatus,
        private readonly lines: OrderLine[],
    )
    {
        super(identity);
    }

    // A new order: its id is a fresh UUIDv7 from the start, and OrderPlaced is recorded on it.
    public static place(customerId: number, lines: readonly OrderLine[]): Order
    {
        if (lines.length === 0)
        {
            throw new EmptyOrderException();
        }

        const order = new Order(Identity.uuid(), customerId, 'placed', [...lines]);
        order.addDomainEvent(new OrderPlaced(order.getId(), customerId));

        return order;
    }

    // An order loaded from storage: its stored id and lines, and no domain events.
    public static reconstitute(id: string, customerId: number, status: OrderStatus, lines: readonly OrderLine[]): Order
    {
        return new Order(Identity.of(id), customerId, status, [...lines]);
    }

    public addLine(line: OrderLine): void
    {
        this.lines.push(line);
    }

    public cancel(): void
    {
        this.status = 'cancelled';
    }

    public getCustomerId(): number
    {
        return this.customerId;
    }

    public getStatus(): OrderStatus
    {
        return this.status;
    }

    public getLines(): readonly OrderLine[]
    {
        return this.lines;
    }

    public total(): Money
    {
        return this.lines.reduce((total, line) => total.add(line.subtotal()), Money.zero());
    }
}
```

- **`addDomainEvent(event)`** is protected: it records an event on the aggregate. A static factory may call it on the instance it builds, as `place()` does.
- **The commit that writes the aggregate releases its events,** once its writes stand — after the COMMIT of the transaction around it, inside one — oldest first, each stamped with the aggregate's id, to the listeners the modules register. A rollback that undoes it puts them back for the next commit ([Events — Domain events](../events/domain-events.md)).
- **`pullDomainEvents()`** returns the recorded events, oldest first, and clears them, so a second call returns an empty array. A pulled event is taken out of release: no listener receives it. A domain unit test reads what an aggregate recorded with it.
- **A root refers to another module's aggregate by its id,** never the aggregate itself: an order holds its customer's id, and the customer belongs to the Accounts module. Where an aggregate lives, and why it belongs to one module, is on [Module structure](../architecture/module-structure.md).

How large an aggregate should be, and the guidance to change one aggregate per transaction, are on Aggregate repositories: [Keep aggregates small](../database/orm/aggregate-repositories.md#keep-aggregates-small) and [One aggregate per transaction](../database/orm/aggregate-repositories.md#one-aggregate-per-transaction).

---

## Value objects

A value object is an immutable value with no identity — a `Sku`, an amount of `Money` — equal to another of its class whenever their values are. `ValueObject`'s constructor is protected and stores the value in `protected readonly value`; `getValue()` reads it back. The constructor validates nothing. By convention a value object has static factories:

- **`create()`** validates and normalises the input, and throws a [domain exception](./domain-exceptions.md) for a value the rules refuse;
- **`reconstitute()`** trusts stored data and validates nothing, so a rule added later never makes rows already stored unloadable.

`Sku` checks its pattern in `create()` and trusts stored data in `reconstitute()`:

```typescript
// modules/Orders/Domain/ValueObjects/Sku.ts
import { ValueObject } from '@shared/Domain/ValueObject';
import { InvalidOrderLineException } from '@modules/Orders/Domain/Exceptions/InvalidOrderLineException';

// A stock-keeping unit: upper-case letters, digits and hyphens.
export class Sku extends ValueObject<string>
{
    private static readonly PATTERN: RegExp = /^[A-Z0-9-]{1,32}$/;

    public static create(value: string): Sku
    {
        if (Sku.PATTERN.test(value) === false)
        {
            throw new InvalidOrderLineException(`'${value}' is not a SKU.`);
        }

        return new Sku(value);
    }

    public static reconstitute(value: string): Sku
    {
        return new Sku(value);
    }
}
```

A value object can carry behaviour, returning a new value rather than changing its own:

```typescript
// modules/Orders/Domain/ValueObjects/Money.ts
import { ValueObject } from '@shared/Domain/ValueObject';
import { InvalidOrderLineException } from '@modules/Orders/Domain/Exceptions/InvalidOrderLineException';

// An amount of money in minor units (pence), so arithmetic stays exact.
export class Money extends ValueObject<number>
{
    public static create(minorUnits: number): Money
    {
        if (Number.isSafeInteger(minorUnits) === false || minorUnits < 0)
        {
            throw new InvalidOrderLineException(`${minorUnits} is not an amount in pence.`);
        }

        return new Money(minorUnits);
    }

    public static reconstitute(minorUnits: number): Money
    {
        return new Money(minorUnits);
    }

    public static zero(): Money
    {
        return new Money(0);
    }

    public add(other: Money): Money
    {
        return new Money(this.value + other.value);
    }

    public times(quantity: number): Money
    {
        return new Money(this.value * quantity);
    }
}
```

`equals(other)` is `true` only when both are of the same class — compared by reference, so two classes wrapping the same value are not equal, nor are a class and its subclass — and their values are equal by the [equality rules](#equality). `Money.create(450).equals(Money.create(450))` is `true`.

**Nothing freezes a value object.** `protected readonly value` is a compile-time guard only; a value object wrapping an array or a plain object can be changed in place through `getValue()`. Immutability is the class's own convention, kept by its factories, so wrap primitives or the [datetime primitives](../datetime/type-model.md), as the example app's `EventDate` wraps a `LocalDateTime` (`apps/example-app/modules/Calendar/Domain/ValueObjects/EventDate.ts`).

---

## Domain events

A domain event records something that happened in the domain. `DomainEvent`'s constructor stamps `occurredAt`, an `Instant`, from `Clock.now()`; a subclass adds what the event carries:

```typescript
// modules/Orders/Domain/Events/OrderPlaced.ts
import { DomainEvent } from '@shared/Domain/DomainEvent';

export class OrderPlaced extends DomainEvent
{
    public static override readonly displayName: string = 'OrderPlaced';

    public constructor(
        public readonly orderId: string,
        public readonly customerId: number,
    )
    {
        super();
    }
}
```

`occurredAt` reads the clock the app binds, or a frozen one in a test (`Clock.freeze()`, `Clock.travel()` — [Clock and testing](../datetime/clock-and-testing.md)). Before any app boots — in a unit test of an aggregate, with only `voltis/domain` loaded — it reads the system clock, so a test of the domain needs nothing booted.

There is one thing a test with nothing booted cannot do: write the time with the configured ISO precision. `toIso()` with no `precision` reads `config('datetime.iso.precision')`, so it — and `JSON.stringify()` of an event, or of a root holding one — throws [`ConfigNotBootstrappedError`](../config/index.md#reading-config-at-runtime) before boot. Compare instants, or give the precision:

```typescript
// Illustrative — in a unit test of Order, with nothing booted
const [placed] = order.pullDomainEvents();

placed.occurredAt.toIso({ precision: 'milliseconds' });   // → '2026-10-27T09:30:00.000Z'
placed.occurredAt.toIso();                                 // throws ConfigNotBootstrappedError
```

A released event carries the id of the aggregate that recorded it, read with `getAggregateId()`; before its commit releases it, the call throws [`DomainEventNotReleasedError`](#domaineventnotreleasederror). A domain event is never queued: a queued listener hears an application event, which the module [publishes](../events/publishing.md) it as.

This page covers the class. When a commit releases an event, what withholds it, who may listen and how a module publishes one to others are on [Events — Domain events](../events/domain-events.md) and [Publishing](../events/publishing.md).

---

## Domain services

A domain service holds a business rule that spans several domain objects and belongs on none of them. It is a plain class in the module's `Domain/Services/`, named by its role (`OrderCreditPolicy`, never `OrderDomainService`), and extends nothing: it has no framework base, no commit methods and no IO.

A customer may owe at most £5,000 across the orders they have placed. The rule reads all of a customer's orders, so no one `Order` can check it:

```typescript
// modules/Orders/Domain/Services/OrderCreditPolicy.ts
import type { Order } from '@modules/Orders/Domain/Entities/Order';
import { CreditLimitExceededException } from '@modules/Orders/Domain/Exceptions/CreditLimitExceededException';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';

/** How much a customer may owe across the orders they have placed. */
export class OrderCreditPolicy
{
    private static readonly CREDIT_LIMIT: Money = Money.create(500_000);   // £5,000, in pence

    public assertWithinLimit(newOrder: Order, customerOrders: readonly Order[]): void
    {
        let owed = newOrder.total();

        for (const order of customerOrders)
        {
            if (order.getStatus() === 'placed')
            {
                owed = owed.add(order.total());
            }
        }

        if (owed.getValue() > OrderCreditPolicy.CREDIT_LIMIT.getValue())
        {
            throw new CreditLimitExceededException();
        }
    }
}
```

The handler that places an order takes the policy in its constructor, beside the repository, and asks it before staging the order:

```typescript
// Illustrative — PlaceOrderHandler.handle(), with the policy injected as creditPolicy
const order = Order.place(action.customerId, lines);
const customerOrders = await this.orders.findForCustomer(action.customerId);

this.creditPolicy.assertWithinLimit(order, customerOrders);

this.orders.stage(order);
await this.commit();
```

- **It loads nothing.** The handler finds the objects the rule judges, through its contracts, and passes them in, so a unit test builds the orders and calls the policy with nothing booted.
- **It throws a domain exception** when the rule is broken, as an entity does, and the interface layer maps that to a response ([Domain and Application Exceptions](./domain-exceptions.md)).
- **It needs no binding.** It is a concrete class exported from a scanned file, so the container builds it for any constructor that asks for it.
- **It judges what this request read.** Two requests placing orders for one customer at once each miss the other's new order, so both can pass. Where a rule must hold exactly under concurrent requests, let one aggregate guard it, with its table's `versionColumn` option, so the second commit fails with `StaleEntityError` ([Optimistic locking](../database/orm/optimistic-locking.md)).

---

## Equality

`ValueObject.equals()` compares two wrapped values by one set of rules. The unit of work tells whether a tracked value changed by the same rules, with one difference ([The unit of work](../database/orm/unit-of-work.md)): it compares a `Date` with the copy its snapshot holds by class and time, so a date edited in place counts as a change, and one replaced by a date of the same class and time does not — though a date a value object holds still compares as that value object's `equals()` compares it. Nested value objects, the datetime primitives and entities compare by their own `equals()`:

| Values | Equal when |
|---|---|
| Numbers and other primitives | `===`, except that `NaN` equals `NaN`. So `0` equals `-0`, and a number never equals a string. |
| `Uint8Array` and its subclasses, `Buffer` included | They hold the same bytes, whichever of the classes each is. Other typed arrays, an `ArrayBuffer` and a `DataView` equal only themselves. |
| Arrays | The same length, element by element. A hole reads as `undefined`, so `[1, , 3]` equals `[1, undefined, 3]`. |
| Plain objects (the shape JSON decodes to) | The same own enumerable keys on both sides, each holding an equal value. A missing key is not a key holding `undefined`. A hidden (non-enumerable) key and a symbol key are compared on neither side, and an `equals` key is data like any other, never called. An object with a `null` prototype is a plain object too. |
| Any other object with an `equals()` method, its own or inherited | Both sides carry the method and share a prototype, and the left side's returns `true`. Any other result, a truthy one included, is unequal, as is a pair where only one side carries the method. |
| A `Date`, a `Map`, a `Set`, any other class instance | Only itself. Two value objects wrapping equal `Date`s are not equal: wrap a datetime primitive instead, which has `equals()`. |

A cycle through arrays or plain objects ends: a pair already being compared further up counts as equal.

---

## Entities inside a request

An entity built inside a request — an HTTP request, or a console command run in a request scope, as commands are by default — belongs to that request, as every row and entity the ORM hands out does. Its constructor hands back the request's own object, and the subclass's constructor and field initialisers go on from `super()` on that object, so every field lives there. From another request, from code no request runs (a timer or a listener set at boot), or once its own request has ended, any read or write through the entity — a field, `getId()`, any method — throws [`RequestOwnedObjectError`](../database/errors.md#requestownedobjecterror) before any value leaves it. Its `reason` is `other-request`, `outside-request` or `request-ended`, and its message names the case. From another request, for an entity not yet tracked, it reads:

```
an entity of class 'Order' belongs to the request it was loaded or made in, and
this is another request: an object the ORM hands out is usable only in its own
request. Find it again in this request, and keep per-request objects out of
singletons and caches.
```

Once the entity is tracked, the message names its table too. One read does not throw: `then` answers `undefined` where the entity may not be read, so `await` on it does not throw either.

So no read or write through the entity reaches it from another request, through a singleton field or a cache — within the limits under [Private fields](#private-fields), and for the values an entity shares as they are (value objects, a collection's keys and members). `instanceof` still works from anywhere. How the ORM keeps state per request, and what that means for singletons and caches, is on [Where state lives](../database/orm/where-state-lives.md).

**Outside any request, an entity is an ordinary object, owned by no request.** In a unit test of the domain, a script, or a module's `boot()`, the constructor hands back the entity itself, usable anywhere, so a domain test never meets the ownership check. Such an entity cannot be staged in a request later — the unit of work tracks only objects that belong to their request, and refuses a plain one with [`UntrackedRowError`](../database/errors.md#untrackedrowerror) — so build the entities a request writes inside it.

### What an entity holds

Inside a request, what an entity stores and hands out follows from whom it belongs to. For every field other than a JavaScript `#private` one ([Private fields](#private-fields)):

| A field holding | Is stored | Reads as |
|---|---|---|
| A primitive | As it is. | The value. |
| An array or a plain object | As a copy, at any depth: the caller's own array is not the entity's. A copied object keeps its own enumerable string keys, as JSON copies them. | The entity's own array or object, owned by the request: it edits in place there and refuses every other request. |
| A `Map` or a `Set` | As a copy. A `Map`'s keys and a `Set`'s members are kept as they are, since a collection finds them by identity. | The entity's own collection, owned by the request, every method checked on every call, so a method or an iterator taken from it is refused elsewhere too. |
| A `Date` | As a copy. | A real `Date`, the same one at every read, whose setters write through to the entity's date in its request and are refused elsewhere. Its getters read the copy, from anywhere, as any copy's do. |
| Bytes (a `Uint8Array` or any other typed array, a `DataView`, an `ArrayBuffer`) | As a copy. | A copy at every read, so an edit made in place is lost. |
| A row or an entity the ORM handed out | As it is — it has an identity. Another request's is refused at the assignment. | Itself. |
| A value object, a datetime primitive, any other class instance | As it is. | Itself, shared: the framework treats these as immutable, and neither copies nor owns them. |

What follows for the classes you write:

- **Keep a collection's keys and members to primitives, entities or immutable values.** They are kept as they are, never copied or owned, so a key edited in place is edited wherever it is held.
- **Declare a bytes field `Readonly<Uint8Array>`,** so assigning one of its bytes is a compile error — a method such as `fill()` or `set()` still compiles, but changes only the copy it is called on — and change the field by assignment:

  ```typescript
  // Illustrative — a method of an entity with a `signature: Readonly<Uint8Array>` field
  public sign(signature: Uint8Array): void
  {
      this.signature = signature;   // stored as a copy
  }
  ```

- **A `Date` field works, and a datetime primitive works better.** A date edited in place — `this.promisedBy.setUTCDate(this.promisedBy.getUTCDate() + 1)` — changes the entity's own date in its request. A `LocalDate` or an `Instant` is immutable, compares by value, and says which kind of time it holds ([The type model](../datetime/type-model.md)).
- **Code that hands an entity's data on — a handler, a controller — builds a DTO,** never hands on the entity. There, `copyOf()` from `voltis/database` makes a plain copy of a row, or of a value read off a row or an entity, for a cache or for work after the request. It refuses an entity the request built or loaded with [`UncopyableEntityError`](../database/errors.md#uncopyableentityerror): a copy of its fields would carry none of its rules. `copyOf(order.getLines())` is refused too, since the lines are entities. An entity no request owns, built outside any request, comes back as it is, uncopied. The array `pullDomainEvents()` returns belongs to the request, while the events in it are class instances no request owns, kept as they are: `[...order.pullDomainEvents()]` is a plain array to hand on.

### Private fields

Make an entity's fields TypeScript-`private`, as the examples do. Every read of one goes through the entity, so it is checked.

A JavaScript `#private` field takes no such check, so the methods and accessors an entity's classes declare check the entity they run on instead: a method borrowed from the prototype and called on another request's entity — `Order.prototype.total.call(cachedOrder)` — is refused, as a read through the entity is. That check covers only the entity a member runs on, and leaves these uncovered:

- **A `#private` field of another entity.** A method that reads `other.#id` of an entity passed to it — an `equals()`-style comparison, say — or a static method that reads `entity.#secret`, reads another request's entity unchecked.
- **A function held in a field.** An arrow function closes over its entity, so one read off the entity while its request ran, and called later from another request, reads a `#private` field unchecked.
- **A member taken from the prototype too early,** before the first entity of its class was made in a booted app, or one defined as non-configurable.
- **What a `#private` field holds.** A value stored there is kept as given, never copied, and one a method returns from it belongs to no request: an array held in a `#private` field and handed out can be changed from another request, and the caller's own array is the entity's.

So keep fields TypeScript-private: a read of one, from any of these, goes through the entity, and is checked.

### Freezing

An entity made inside a request cannot be frozen, sealed or made non-extensible: the unit of work writes an object's key, version and times when a commit applies. Each throws a `TypeError`, `Object.freeze(this)` in the entity's own constructor included:

```
An object the ORM hands out cannot be frozen, sealed or made non-extensible:
the unit of work writes its key, its version and its times when a commit
applies. Freeze a copy instead: Object.freeze({ ...object }).
```

Outside a request the same entity freezes, so an entity that freezes itself passes its unit tests and fails in its first request. From a frame that may not use the entity, the ownership check refuses first, with `RequestOwnedObjectError`.

---

## What the domain layer never imports

A module's `Domain/` imports only `voltis/domain`, `voltis/exceptions` (for `DomainException`) and `voltis/datetime` — never `voltis/database`, `voltis/http` or `voltis/application`, and never the module's Application or Infrastructure layers.

- **Why.** The domain holds the rules, and nothing else: no SQL, no status codes, no commit. A rule written that way runs the same in a controller, a command or a job, and is tested with nothing booted.
- **Where the rest goes.** Persistence lives in the module's Infrastructure layer, which maps rows to domain objects and back; HTTP in its Interface layer, which translates [domain exceptions](./domain-exceptions.md) to responses; and the commit in the code that stages its changes, its handlers and services ([The application layer](./application-layer.md)).
- **A domain service** — rules that belong on no single entity or value object — lives in `Domain/Services/` and depends only on domain types and the imports above. It takes the objects it judges as arguments; the handler that calls it loads them ([Domain services](#domain-services)).
- **It is a convention.** The framework's own Domain module is pure, and its tests guard that; nothing checks an app's `Domain/` imports.

The layers and their dependency rules are on [Module structure](../architecture/module-structure.md).

---

## Errors

The domain layer meets errors of different kinds, and they are not interchangeable:

- **`DomainException`, from `voltis/exceptions`,** is the base for your business rules: an order with no lines, a malformed SKU. You write the subclasses (`EmptyOrderException`), and translate them to HTTP at the interface ([Domain and Application Exceptions](./domain-exceptions.md)).
- **`DomainModelError`, from `voltis/domain`,** is the base for the domain layer's own refusals: something it could not do, such as answer `getId()` before an id exists. The framework throws its subclasses.

Unhandled, a `DomainModelError` answers with the default 500 and is logged at error level, as any `Error` is. `{ exceptions: [DomainModelError], handler }` on the HTTP kernel catches the whole family ([Exception handling](./exception-handling.md)).

### `DomainModelError`

| | |
|---|---|
| `code` | an abstract `string`, set by each subclass |
| Fields | `code`; a `cause` given to the constructor's `options` |
| Fires when | Never itself: it is the abstract base of the errors below, extending `Error`. |

**Resolution:** catch the family by this class; branch on `code` or on the subclass.

### `EntityIdentityNotAssignedError`

| | |
|---|---|
| `code` | `"domain-entity-identity-not-assigned"` |
| Fields | `entityName: string` — the entity's class |
| Fires when | `getId()` is called on an entity whose id is still pending: it was created with `Identity.pending()`, and no commit has inserted it yet, or a rollback undid the INSERT that assigned it. |

For an `Invoice` entity created with `Identity.pending()`:

```
Invoice's id is not assigned yet: it was created with Identity.pending(), so the
database assigns the id when the entity is first committed. Commit before
reading the id, inside transactional() if it is needed mid-operation.
```

**Resolution:** commit before reading the id — inside `transactional()` when it is needed mid-operation — or check `hasId()` first. When the app can choose the id, `Identity.uuid()` assigns one at creation.

### `InvalidEntityKeyError`

| | |
|---|---|
| `code` | `"domain-invalid-entity-key"` |
| Fields | `reason: InvalidEntityKeyReason` — `"unsafe-integer"` or `"lone-surrogate"` |
| Fires when | `Identity.of()` is given a numeric id that is not a safe integer (`unsafe-integer`), or a string id holding a lone surrogate (`lone-surrogate`). The message names the kind of id, never the id. |

For `unsafe-integer`:

```
Identity.of() was given a numeric id that is not a safe integer. A numeric id
must be a whole number between -(2^53 - 1) and 2^53 - 1; use a string id for
anything else.
```

For `lone-surrogate`:

```
Identity.of() was given a string id holding a lone surrogate, half of a UTF-16
pair, which has no UTF-8 form, so no database column can store the id as
written. Check the id with isWellFormed(), or replace such characters
deliberately with toWellFormed().
```

**Resolution:** for `unsafe-integer`, key by a string when the id can exceed 2^53 − 1, and never by a fraction; for `lone-surrogate`, check the id with `isWellFormed()` where it enters the app, or replace the characters deliberately with `toWellFormed()`.

### `DomainEventNotReleasedError`

| | |
|---|---|
| `code` | `"domain-event-not-released"` |
| Fields | `eventName: string` — the event's class |
| Fires when | `getAggregateId()` is called on a domain event no commit has released: one the aggregate still holds, one pulled with `pullDomainEvents()`, or one built outside an aggregate, as in a test. |

For an `OrderPlaced` event:

```
OrderPlaced has no aggregate id yet: a domain event is given the id of the
aggregate that recorded it when the commit that writes that aggregate releases
it. Read getAggregateId() in a listener of the event, not on an event the
aggregate still holds or one pulled with pullDomainEvents().
```

**Resolution:** read the aggregate's id in a listener, where the event has been released, or carry the id on the event as a field of its own when the code that records it knows it.

---

## What to watch

- **An entity that freezes itself fails in a request.** `Object.freeze(this)` passes every unit test and throws a `TypeError` the first time the entity is made inside a request ([Freezing](#freezing)). Keep an entity's fields `private readonly` instead, and freeze copies.
- **Inside a request, an entity stores copies; outside one, it stores what it is given.** In a unit test, an array passed to a constructor is the entity's own array, and an edit to it afterwards shows on the entity; in a request it does not. Copy in the factory, as `Order.place()` does with `[...lines]`, so the two behave alike. A JavaScript `#private` field is the exception: it stores what it is given in a request too.
- **A `#private` field is outside the request's ownership.** What it holds is stored as given and handed out unowned, and another entity's `#private` field reads unchecked ([Private fields](#private-fields)). Keep fields TypeScript-private.
- **A bytes field edited in place loses the edit.** Every read is a copy. Declare it `Readonly<Uint8Array>`, which refuses assigning a byte (though not `fill()` or `set()`), and assign a new value.
- **A value object is shared as it is.** The framework neither copies nor owns one, so a value object wrapping an array can be changed through `getValue()` by any code that holds it, from any request. Wrap primitives or datetime primitives, or freeze what a value object holds in its factory.
- **`getId()` refuses a pending id.** Code that needs a new entity's id before its commit — to put it in a response, an event or a log line — uses `Identity.uuid()`, or reads it after `await this.commit()`.
- **`toIso()` needs a booted app.** In a test with nothing booted, write an event's time with `toIso({ precision })`, or compare the instants.
- **`JSON.stringify()` of an entity writes its internals.** Shape a response through a resource or a DTO.
- **A test inside a request scope reads an entity's `Map` or `Set` as `{}` through Bun's `toEqual()`.** Compare `copyOf(...)` of the collection, or its entries (`[...collection]`), instead.

---

## Related

- [Domain and Application Exceptions](./domain-exceptions.md) — `DomainException` and `AppException`: the business-rule errors the domain throws, and how they reach HTTP.
- [Aggregate repositories](../database/orm/aggregate-repositories.md) — mapping a root and its parts to rows with `toDomain()` and `toRow()`, and how large an aggregate should be.
- [The application layer](./application-layer.md) — the handlers and services that build domain objects, stage them and commit.
- [Events — Domain events](../events/domain-events.md) — what happens to an event an aggregate records: its release, its listeners and what withholds them.
- [Module structure](../architecture/module-structure.md) — where the domain layer sits in a module, and the dependency rules between layers.
- [Domain-driven design and MVC](../architecture/ddd-and-mvc.md) — what an entity, a value object and an aggregate are for, in brief, and when a module needs none of them.
- [Where state lives](../database/orm/where-state-lives.md) — request-owned objects, singletons and caches, and handing data on with `copyOf()`.
- [The type model](../datetime/type-model.md) — the immutable datetime primitives a value object or an entity holds instead of a `Date`.
