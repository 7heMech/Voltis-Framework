import { describe, expect, test } from "bun:test";

import { ValueObject } from "@voltis/modules/Domain/main";

/**
 * A value object is equal to another when both are the same class and
 * wrap the same value, judged structurally: an equal copy of a value
 * is the same value, while the same value in another class is not.
 */

type AddressFields = { readonly street: string; readonly postcode: string };
type MoneyFields = { readonly amountInPence: number; readonly currency: string };

class EmailAddress extends ValueObject<string>
{
    public static create(value: string): EmailAddress
    {
        return new EmailAddress(value);
    }
}

/** A subclass of a value object: the same value never makes it an `EmailAddress`. */
class WorkEmailAddress extends EmailAddress
{
    public static override create(value: string): WorkEmailAddress
    {
        return new WorkEmailAddress(value);
    }
}

/** An unrelated value object over the same kind of value. */
class Username extends ValueObject<string>
{
    public static create(value: string): Username
    {
        return new Username(value);
    }
}

class Address extends ValueObject<AddressFields>
{
    public static create(fields: AddressFields): Address
    {
        return new Address(fields);
    }
}

class Money extends ValueObject<MoneyFields>
{
    public static create(amountInPence: number, currency: string): Money
    {
        return new Money({ amountInPence: amountInPence, currency: currency });
    }
}

/** Wraps two value objects, which are compared by their own equality. */
class PriceBreakdown extends ValueObject<{ readonly net: Money; readonly gross: Money }>
{
    public static create(net: Money, gross: Money): PriceBreakdown
    {
        return new PriceBreakdown({ net: net, gross: gross });
    }
}

class Measurement extends ValueObject<number>
{
    public static create(value: number): Measurement
    {
        return new Measurement(value);
    }
}

/** Wraps a plain object holding a `Date`. */
class Deadline extends ValueObject<{ readonly due: Date }>
{
    public static create(due: Date): Deadline
    {
        return new Deadline({ due: due });
    }
}

describe("ValueObject.getValue()", () => {
    test("answers with the value it wraps, an object as the same reference", () => {
        const fields: AddressFields = { street: "1 Station Road", postcode: "AB1 2CD" };

        expect(EmailAddress.create("ada@example.com").getValue()).toBe("ada@example.com");
        expect(Address.create(fields).getValue()).toBe(fields);
    });
});

describe("ValueObject.equals()", () => {
    test("the same class wrapping an equal value is the same value, an equal copy of an object included", () => {
        expect(EmailAddress.create("ada@example.com").equals(EmailAddress.create("ada@example.com"))).toBe(true);
        expect(Address.create({ street: "1 Station Road", postcode: "AB1 2CD" })
            .equals(Address.create({ postcode: "AB1 2CD", street: "1 Station Road" }))).toBe(true);
    });

    test("a different value is a different value object", () => {
        expect(EmailAddress.create("ada@example.com").equals(EmailAddress.create("alan@example.com"))).toBe(false);
        expect(Address.create({ street: "1 Station Road", postcode: "AB1 2CD" })
            .equals(Address.create({ street: "2 Station Road", postcode: "AB1 2CD" }))).toBe(false);
    });

    test("the same value in another class is not equal, a subclass included, whichever side asks", () => {
        const email = EmailAddress.create("ada@example.com");
        const username = Username.create("ada@example.com");
        const workEmail = WorkEmailAddress.create("ada@example.com");

        expect([email.equals(username), username.equals(email)]).toEqual([false, false]);
        expect([email.equals(workEmail), workEmail.equals(email)]).toEqual([false, false]);
    });

    test("value objects nested in the value compare by their own equality", () => {
        const breakdown = PriceBreakdown.create(Money.create(1_000, "GBP"), Money.create(1_200, "GBP"));

        expect(breakdown.equals(PriceBreakdown.create(Money.create(1_000, "GBP"), Money.create(1_200, "GBP")))).toBe(true);
        expect(breakdown.equals(PriceBreakdown.create(Money.create(1_000, "GBP"), Money.create(1_200, "EUR")))).toBe(false);
    });

    test("a wrapped NaN equals itself, as the domain's one equality makes every value equal itself", () => {
        expect(Measurement.create(Number.NaN).equals(Measurement.create(Number.NaN))).toBe(true);
    });

    test("a Date the value holds is compared by identity: the same Date is the same value, another holding the same time is not", () => {
        const due = new Date(Date.UTC(2026, 9, 1));

        expect(Deadline.create(due).equals(Deadline.create(due))).toBe(true);
        expect(Deadline.create(due).equals(Deadline.create(new Date(due.getTime())))).toBe(false);
    });
});
