import { afterEach, describe, expect, test } from "bun:test";

import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Entity } from "#voltis/modules/Domain/Entity";
import { Identity } from "#voltis/modules/Domain/Identity";
import { EntityOwnership } from "#voltis/modules/Domain/Internal/EntityOwnership";

/**
 * The seam through which an entity, as it is constructed, is claimed
 * by the request it is made in. Unbound, it hands the entity back
 * unchanged, so the domain layer works with no database bound; bound,
 * what the claim hands back is what `new` yields, and a subclass's
 * constructor and field initialisers go on from there on that object.
 */

class Customer extends Entity<number>
{
    private email: string;

    private constructor(identity: Identity<number>, email: string)
    {
        super(identity);
        this.email = email;
    }

    public static register(email: string): Customer
    {
        return new Customer(Identity.pending(), email);
    }

    public getEmail(): string
    {
        return this.email;
    }
}

class Basket extends AggregateRoot<number>
{
    private readonly items: string[] = [];

    private constructor(identity: Identity<number>)
    {
        super(identity);
    }

    public static open(): Basket
    {
        return new Basket(Identity.pending());
    }

    public add(item: string): void
    {
        this.items.push(item);
    }

    public getItems(): readonly string[]
    {
        return this.items;
    }
}

afterEach(() =>
{
    EntityOwnership.reset();
});

describe("EntityOwnership", () => {
    test("unbound, an entity is constructed unchanged, and the seam says it is unbound", () => {
        expect(EntityOwnership.isBound()).toBe(false);

        const customer = Customer.register("ada@example.test");

        expect(customer).toBeInstanceOf(Customer);
        expect(Object.getPrototypeOf(customer)).toBe(Customer.prototype);
        expect(customer.getEmail()).toBe("ada@example.test");
    });

    test("bound, what the claim hands back is what `new` yields, and the subclass's constructor and field initialisers run on it", () => {
        const claimed: object[] = [];

        EntityOwnership.bind((entity) =>
        {
            // A proxy, as the engine binds: a subclass's own writes land on
            // the entity through it, and are recorded here.
            const proxy = new Proxy(entity, {});

            claimed.push(proxy);

            return proxy;
        });

        const customer = Customer.register("ada@example.test");
        const basket = Basket.open();

        basket.add("tea");

        expect(EntityOwnership.isBound()).toBe(true);
        expect(claimed).toHaveLength(2);
        expect(customer).toBe(claimed[0] as Customer);
        expect(basket).toBe(claimed[1] as Basket);
        expect(customer.getEmail()).toBe("ada@example.test");
        expect(basket.getItems()).toEqual(["tea"]);
        expect(basket.pullDomainEvents()).toEqual([]);
    });

    test("the claim sees the entity with its identity set, before the subclass adds its own fields", () => {
        const seenAtClaim: { identityAssigned: boolean | null; emailPresent: boolean | null } = { identityAssigned: null, emailPresent: null };

        EntityOwnership.bind((entity) =>
        {
            seenAtClaim.identityAssigned = (entity as Customer).hasId();
            seenAtClaim.emailPresent = Object.hasOwn(entity, "email");

            return entity;
        });

        Customer.register("ada@example.test");

        expect(seenAtClaim).toEqual({ identityAssigned: false, emailPresent: false });
    });

    test("reset() unbinds, so a later entity is constructed unchanged, and binding again replaces the claim", () => {
        const firstClaim: object[] = [];
        const secondClaim: object[] = [];

        EntityOwnership.bind((entity) =>
        {
            firstClaim.push(entity);

            return entity;
        });
        EntityOwnership.reset();

        Customer.register("unclaimed@example.test");

        EntityOwnership.bind((entity) =>
        {
            secondClaim.push(entity);

            return entity;
        });
        Customer.register("claimed@example.test");

        expect(firstClaim).toHaveLength(0);
        expect(secondClaim).toHaveLength(1);
    });
});
