import { describe, expect, test } from "bun:test";

import { Entity, EntityIdentityNotAssignedError, Identity } from "@voltis/modules/Domain/main";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The entity base: an id it refuses to answer while pending rather
 * than hand back a placeholder, the class it names in that refusal,
 * and equality by class and id, so two objects for one row are one
 * entity and two new rows are never one.
 */

/** Declares no `displayName`, so it is named by its class. */
class Customer extends Entity<number>
{
    protected constructor(identity: Identity<number>)
    {
        super(identity);
    }

    public static withIdentity(identity: Identity<number>): Customer
    {
        return new Customer(identity);
    }
}

/** A subclass: the same id never makes it the same entity as a `Customer`. */
class PreferredCustomer extends Customer
{
    public static override withIdentity(identity: Identity<number>): PreferredCustomer
    {
        return new PreferredCustomer(identity);
    }
}

/** An unrelated entity class over the same kind of id. */
class Supplier extends Entity<number>
{
    protected constructor(identity: Identity<number>)
    {
        super(identity);
    }

    public static withIdentity(identity: Identity<number>): Supplier
    {
        return new Supplier(identity);
    }
}

/** Declares a `displayName` that differs from its class name, as a minified build's class name would. */
class InvoiceRecord extends Entity<string>
{
    public static readonly displayName: string = "Invoice";

    protected constructor(identity: Identity<string>)
    {
        super(identity);
    }

    public static pending(): InvoiceRecord
    {
        return new InvoiceRecord(Identity.pending());
    }
}

/** Inherits `InvoiceRecord`'s `displayName` and declares none of its own. */
class CreditNote extends InvoiceRecord
{
    public static override pending(): CreditNote
    {
        return new CreditNote(Identity.pending());
    }
}

describe("getId()", () => {
    test("answers with an assigned id", () => {
        expect(Customer.withIdentity(Identity.of(7)).getId()).toBe(7);
    });

    test("refuses a pending id with EntityIdentityNotAssignedError, naming the entity and the fix, rather than answer with a placeholder", () => {
        const refusal = FailureCapture.thrown(() => Customer.withIdentity(Identity.pending()).getId(), EntityIdentityNotAssignedError);

        expect(refusal.entityName).toBe("Customer");
        expect(refusal.message).toStartWith("Customer's id is not assigned yet");
        expect(refusal.message).toContain("Identity.pending()");
        expect(refusal.message).toContain("Commit before reading the id");
        expect(refusal.message).toContain("transactional()");
    });

    test("names an entity by the displayName it declares itself, which survives a minified build", () => {
        const refusal = FailureCapture.thrown(() => InvoiceRecord.pending().getId(), EntityIdentityNotAssignedError);

        expect(refusal.entityName).toBe("Invoice");
        expect(refusal.message).toStartWith("Invoice's id is not assigned yet");
    });

    test("names a subclass that declares no displayName by its own class, never by the displayName it inherits", () => {
        const refusal = FailureCapture.thrown(() => CreditNote.pending().getId(), EntityIdentityNotAssignedError);

        expect(refusal.entityName).toBe("CreditNote");
    });
});

describe("hasId()", () => {
    test("is false while the id is pending and true once it is known", () => {
        expect(Customer.withIdentity(Identity.pending()).hasId()).toBe(false);
        expect(Customer.withIdentity(Identity.of(7)).hasId()).toBe(true);
    });
});

describe("equals()", () => {
    test("two objects of one class with the same id are the same entity", () => {
        expect(Customer.withIdentity(Identity.of(7)).equals(Customer.withIdentity(Identity.of(7)))).toBe(true);
    });

    test("different ids are different entities", () => {
        expect(Customer.withIdentity(Identity.of(7)).equals(Customer.withIdentity(Identity.of(8)))).toBe(false);
    });

    test("-0 and 0 are the same id, as they are the same whole number", () => {
        expect(Customer.withIdentity(Identity.of(-0)).equals(Customer.withIdentity(Identity.of(0)))).toBe(true);
    });

    test("the same id in another class is another entity, a subclass included, whichever side asks", () => {
        const customer = Customer.withIdentity(Identity.of(7));
        const supplier = Supplier.withIdentity(Identity.of(7));
        const preferredCustomer = PreferredCustomer.withIdentity(Identity.of(7));

        expect([customer.equals(supplier), supplier.equals(customer)]).toEqual([false, false]);
        expect([customer.equals(preferredCustomer), preferredCustomer.equals(customer)]).toEqual([false, false]);
    });

    test("an entity equals itself, even while its id is pending", () => {
        const customer = Customer.withIdentity(Identity.pending());

        expect(customer.equals(customer)).toBe(true);
    });

    test("two pending entities are the same only when they are the same object, so two new rows are never one", () => {
        const first = Customer.withIdentity(Identity.pending());
        const second = Customer.withIdentity(Identity.pending());

        expect([first.equals(second), second.equals(first)]).toEqual([false, false]);
    });

    test("a pending entity is not the entity an assigned id names, whichever side asks", () => {
        const pending = Customer.withIdentity(Identity.pending());
        const assigned = Customer.withIdentity(Identity.of(7));

        expect([pending.equals(assigned), assigned.equals(pending)]).toEqual([false, false]);
    });
});
