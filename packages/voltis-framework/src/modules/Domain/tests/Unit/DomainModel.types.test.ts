import { describe, expect, test } from "bun:test";

import {
    AggregateRoot,
    DomainEvent,
    DomainModelError,
    Entity,
    EntityIdentityNotAssignedError,
    Identity,
    InvalidEntityKeyError,
    ValueObject,
} from "@voltis/modules/Domain/main";
import type { EntityKey, InvalidEntityKeyReason } from "@voltis/modules/Domain/main";
import type { IdentityAssignment } from "@voltis/modules/Domain/Types/IdentityAssignment";
import type { Equal, Expect } from "@voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * How the domain bases are typed: an entity is identified by a string
 * or a number and nothing else, its id reads back as the type it was
 * declared with, entities and value objects of different id or value
 * types never compare, and what only the class itself may do — record
 * an event, read its wrapped value directly, construct an identity —
 * stays out of reach. The errors' codes and reasons are closed literal
 * types, so a caller can switch over them exhaustively.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

class Customer extends Entity<number>
{
    private constructor(identity: Identity<number>)
    {
        super(identity);
    }

    public static reconstitute(id: number): Customer
    {
        return new Customer(Identity.of(id));
    }
}

class Invoice extends Entity<string>
{
    private constructor(identity: Identity<string>)
    {
        super(identity);
    }

    public static create(): Invoice
    {
        return new Invoice(Identity.uuid());
    }
}

class OrderPlaced extends DomainEvent
{
}

class Order extends AggregateRoot<number>
{
    private constructor(identity: Identity<number>)
    {
        super(identity);
    }

    public static place(): Order
    {
        const order = new Order(Identity.pending());

        order.addDomainEvent(new OrderPlaced());

        return order;
    }
}

class EmailAddress extends ValueObject<string>
{
    public static create(value: string): EmailAddress
    {
        return new EmailAddress(value);
    }
}

class Quantity extends ValueObject<number>
{
    public static create(value: number): Quantity
    {
        return new Quantity(value);
    }
}

function vocabularyShapes(): void
{
    type _Pins = [
        Expect<Equal<EntityKey, string | number>>,
        Expect<Equal<InvalidEntityKeyReason, "unsafe-integer" | "lone-surrogate">>,
        Expect<Equal<IdentityAssignment<number>, { readonly state: "assigned"; readonly id: number } | { readonly state: "pending" }>>,
        Expect<Equal<EntityIdentityNotAssignedError["code"], "domain-entity-identity-not-assigned">>,
        Expect<Equal<InvalidEntityKeyError["code"], "domain-invalid-entity-key">>,
        Expect<Equal<InvalidEntityKeyError["reason"], InvalidEntityKeyReason>>,
        Expect<Equal<EntityIdentityNotAssignedError["entityName"], string>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function identitiesAndIds(): void
{
    const customer = Customer.reconstitute(7);
    const id = customer.getId();
    const uuidIdentity = Identity.uuid();
    const pendingIdentity = Identity.pending<string>();
    const events = Order.place().pullDomainEvents();
    const email = EmailAddress.create("ada@example.com").getValue();

    type _Pins = [
        Expect<Equal<typeof id, number>>,
        Expect<Equal<typeof uuidIdentity, Identity<string>>>,
        Expect<Equal<typeof pendingIdentity, Identity<string>>>,
        Expect<Equal<typeof events, DomainEvent[]>>,
        Expect<Equal<typeof email, string>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function refusedAtCompileTime(): void
{
    const customer = Customer.reconstitute(7);
    const invoice = Invoice.create();
    const order = Order.place();
    const email = EmailAddress.create("ada@example.com");
    const quantity = Quantity.create(3);

    // @ts-expect-error — a boolean is no entity key
    void Identity.of(true);
    // @ts-expect-error — nor is null: a pending id is Identity.pending()
    void Identity.of(null);
    // @ts-expect-error — an identity is made only through of(), pending() and uuid()
    void new Identity({ state: "pending" });
    // @ts-expect-error — an entity keyed by numbers never compares with one keyed by strings
    void customer.equals(invoice);
    // @ts-expect-error — a value object over strings never compares with one over numbers
    void email.equals(quantity);
    // @ts-expect-error — only the aggregate records the events its changes raise
    order.addDomainEvent(new OrderPlaced());
    // @ts-expect-error — the wrapped value is read through getValue()
    void email.value;
    // @ts-expect-error — the family base is abstract
    void new DomainModelError("a mechanism failure");
    // @ts-expect-error — a reason outside the closed union
    void new InvalidEntityKeyError("not-a-number");
}

// @ts-expect-error — an entity is identified by a string or a number, never a boolean
abstract class FlaggedEntity extends Entity<boolean>
{
}

describe("the domain bases' typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([
            typeof vocabularyShapes,
            typeof identitiesAndIds,
            typeof refusedAtCompileTime,
            typeof FlaggedEntity,
        ]).toEqual(["function", "function", "function", "function"]);
    });
});
