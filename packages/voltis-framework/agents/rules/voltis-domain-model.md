# Voltis domain model

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before writing or changing anything in a module's `Domain/` folder: an entity, an aggregate root, a value object, a domain event, a domain service or a domain exception.

## What the domain layer is for

A module's `Domain/` holds its business rules in plain TypeScript, with no IO, no SQL, no status codes and no commit. Handlers load domain objects through contracts, ask them to change and stage them; an aggregate repository maps them to rows and back. Where each kind of file goes is in `voltis-app-structure.md`.

- **Only on tier 2.** A module whose data carries no rules has no domain classes: its controller changes a table repository's rows.
- **It imports `voltis/domain`, `voltis/exceptions`, `voltis/datetime` and its own module's domain classes.** Never `voltis/database`, `voltis/http` or `voltis/application`, and never the module's Application or Infrastructure.
- **Classes extend the app's bases,** `@shared/Domain/Entity`, `AggregateRoot`, `ValueObject` and `DomainEvent`, never `voltis/domain`'s directly. `Identity` is imported from `voltis/domain`. The shared `AggregateRoot` extends `voltis/domain`'s, not the shared `Entity`, so behaviour every entity should share goes in both files.

## Identity

An entity is given an `Identity` by the factory that builds it. Its id, an `EntityKey`, is a `string` or a `number`.

| Factory | Use it for |
| --- | --- |
| `Identity.uuid()` | A new entity on a uuid-keyed table: a UUIDv7, assigned at once. |
| `Identity.pending()` | A new entity whose key the database fills (an identity column, `serial()`). It has no id until the commit that inserts it. |
| `Identity.of(id)` | Rebuilding a stored entity, or an id the app already knows. |

- **`getId()` throws `EntityIdentityNotAssignedError` while the id is pending.** Check `hasId()`, or read the id after `await this.commit()`.
- **Choose `Identity.uuid()`** when code needs the id before the commit, such as an event the factory records, or when a unit test builds the entity with no database, which cannot fill a pending id.
- **`Identity.of()` refuses** a number that is not a safe integer and a string holding a lone surrogate (`InvalidEntityKeyError`). Use a string for any id that can exceed 2^53 − 1.

## Entities and aggregate roots

An aggregate root is the entity outside code holds: it owns its parts and records domain events. The framework gives an entity no factory. Each entity class makes its constructor **private** (the base's is protected) and declares two static factories:

- **`create()`, or a domain verb such as `place()`,** checks the rules, chooses the identity and records the events.
- **`reconstitute()`** rebuilds a stored entity with `Identity.of(id)`. It checks no rule and records no event, so a rule added later never makes a stored row unloadable. The aggregate repository's `toDomain()` calls it.

```ts
// modules/Orders/Domain/Entities/Order.ts
import { Identity } from 'voltis/domain';

import { AggregateRoot } from '@shared/Domain/AggregateRoot';
import type { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { OrderPlaced } from '@modules/Orders/Domain/Events/OrderPlaced';
import { EmptyOrderException } from '@modules/Orders/Domain/Exceptions/EmptyOrderException';

export type OrderStatus = 'placed' | 'cancelled';

export class Order extends AggregateRoot<string>
{
    public static readonly displayName: string = 'Order';

    private constructor(
        identity: Identity<string>,
        private readonly customerId: number,   // another module's aggregate, held by its id
        private status: OrderStatus,
        private readonly lines: OrderLine[],
    )
    {
        super(identity);
    }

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

    public static reconstitute(id: string, customerId: number, status: OrderStatus, lines: readonly OrderLine[]): Order
    {
        return new Order(Identity.of(id), customerId, status, [...lines]);
    }
}
```

- **`equals()` compares identity, never fields:** the same class, and both ids assigned and `===`. Two entities whose ids are both pending are equal only when they are one object.
- **Fields are TypeScript `private`, never `#private`.** An entity made in a request belongs to it, and the framework checks every read through the entity; a `#private` field is only partly covered by that check. Copy what a factory is given (`[...lines]`), so a unit test and a request behave alike.
- **Declare `public static readonly displayName`,** so the framework's error messages keep the class's name after a production build shortens it.
- **A part, such as an `OrderLine`, extends `Entity`** and is reached only through its root. A collection that grows without limit, such as a customer's orders, is an aggregate of its own, referred to by id.

## Value objects

A value object is an immutable value with no identity: a `Sku`, an amount of money as a safe integer of minor units, a delivery date.

```ts
// modules/Orders/Domain/ValueObjects/DeliveryDate.ts
import type { LocalDate } from 'voltis/datetime';

import { ValueObject } from '@shared/Domain/ValueObject';
import { DeliveryDateInPastException } from '@modules/Orders/Domain/Exceptions/DeliveryDateInPastException';

export class DeliveryDate extends ValueObject<LocalDate>
{
    // The caller passes today's date, from Clock.today(zone), so this runs with nothing booted.
    public static create(value: LocalDate, today: LocalDate): DeliveryDate
    {
        if (value.isBefore(today))
        {
            throw new DeliveryDateInPastException(value.toIso());
        }

        return new DeliveryDate(value);
    }

    public static reconstitute(value: LocalDate): DeliveryDate
    {
        return new DeliveryDate(value);
    }

    public postponedBy(days: number): DeliveryDate
    {
        return new DeliveryDate(this.value.plusDays(days));
    }
}
```

- **`create()` validates and normalises; `reconstitute()` trusts stored data.** The base's constructor is protected, so the factories are the only way to make one.
- **A change returns a new value object.** Nothing freezes one: `readonly` guards only at compile time. Wrap primitives or datetime values, never an array or a plain object that `getValue()` would hand out to be changed.
- **`equals()` needs the same class and equal values.** A value with an `equals()` of its own, such as a `LocalDate`, compares through it; a `Date` equals only itself.

## Domain events

A domain event extends `@shared/Domain/DomainEvent`, is named as a past fact (`OrderPlaced`), takes what it carries as `public readonly` constructor parameters, calls `super()`, and declares `public static override readonly displayName`.

- **A root records an event with the protected `addDomainEvent()`.** Nothing is delivered then. The event's `occurredAt`, an `Instant`, is read from the clock as it is made.
- **The commit that writes the root releases its events,** once its writes stand, to the listeners registered in the module's `events()` hook. A rollback puts them back for the next commit. A root that is never staged releases nothing.
- **Never `dispatch()` a domain event, or pass one to `commit({ events })`:** both are refused with `DomainEventDispatchError`.
- **An event carries ids and plain values,** never an entity or a row. `getAggregateId()` works only once the event is released, in a listener, so carry the id as a field when the root knows it.
- **Other modules never hear a domain event.** The module publishes it as an application event in its `events()` hook: `events.publish(OrderPlaced, OrderPlacedEvent)`.
- **`pullDomainEvents()` returns and clears what a root recorded,** for a unit test to read. A pulled event is never released.

## Domain services

- **A plain class in `Domain/Services/`,** named by its role (`OrderCreditPolicy`, never `OrderDomainService`). It extends nothing, has no commit methods and does no IO.
- **It loads nothing.** The handler injects it, finds the objects it judges through the module's contracts, and passes them in. It needs no binding.
- **It throws a domain exception** when its rule is broken. It judges only what this request read, so a rule that must hold under concurrent requests belongs on one aggregate whose table has the `versionColumn` option.

## Domain exceptions

- **A broken business rule extends `DomainException`** from `voltis/exceptions`, in `Domain/Exceptions/`: `EmptyOrderException`. Its constructor calls `super(message, options)`, passing `{ cause }` on when it wraps another error, and sets `this.name`; the class declares `public static override readonly displayName`. Both hold the class's name. `voltis-application-layer.md` shows the same shape for an `AppException`.
- **No status code and no `voltis/http`.** The Interface layer maps the exception to a response, in a `ControllerExceptionHandler` or an `HttpExceptionHandler`; unmapped, it is logged and answered with a 500.
- **A use case that cannot go ahead,** such as a slug already taken, is an `AppException`, not a domain exception.
- **`DomainModelError` and its subclasses are the framework's own refusals,** such as `EntityIdentityNotAssignedError`. Never extend them for a business rule.

## Dates and times

Domain code holds `voltis/datetime` values, never a `Date`: they are immutable and compare by value.

| The value is | Use |
| --- | --- |
| A moment: when an order was placed, when a code expires | `Instant` |
| A date with no time: a delivery date, a birthday | `LocalDate` |
| A time of day, or a date and time to place in a zone later | `LocalTime`, `LocalDateTime` |
| A moment that keeps its zone: a meeting at 09:00 in London | `ZonedDateTime` |
| An amount of time: a grace period | `Duration` |

- **"Now" is `Clock.now()`,** which a test freezes with `Clock.freeze()`. `Instant.now()` and `LocalDate.today()` read the real time and ignore a frozen clock.
- **Pass the time or the zone in.** `Clock.today()` with no zone, and an `Instant`'s `toIso()` with no `precision`, read the config, so both throw `ConfigNotBootstrappedError` in a unit test with nothing booted.
- **A zone is an `IanaTimeZone`,** a branded string: `'Europe/London' as IanaTimeZone` for a literal, and `ZonedDateTime.assertValidZone(zone)` for one from input.

## Mistakes to avoid

- A public constructor, or `new Order(...)` outside the class: use `create()`, a domain verb or `reconstitute()`.
- A `reconstitute()` that validates, or records an event.
- `Object.freeze(this)` in an entity: it throws a `TypeError` in the first request, since the unit of work writes onto the object.
- A domain class importing `voltis/database`, `voltis/http`, a repository or its contract.
- A domain event dispatched by hand, or heard by a listener in another module.
- A `Date` field, or `new Date()` for "now".

## Read next

- `../../docs/core-concepts/domain-model.md`: identities, entities, roots, value objects, events, services, equality and the domain's own errors.
- `../../docs/core-concepts/domain-exceptions.md`: domain and application exceptions, and mapping them to HTTP.
- `../../docs/events/domain-events.md`: when a commit releases an event, and what holds one back.
- `../../docs/database/orm/aggregate-repositories.md`: `toDomain()`, `toRow()`, parts, and keeping aggregates small.
- `../../docs/datetime/type-model.md` and `../../docs/datetime/clock-and-testing.md`: choosing a datetime type, and the clock a test freezes.
