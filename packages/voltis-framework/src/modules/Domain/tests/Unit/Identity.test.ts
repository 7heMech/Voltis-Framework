import { describe, expect, test } from "bun:test";

import { Entity, Identity, InvalidEntityKeyError } from "@voltis/modules/Domain/main";
import { EntityIdentityProtocol } from "@voltis/modules/Domain/Internal/EntityIdentityProtocol";

class Customer extends Entity<string>
{
    private constructor(identity: Identity<string>)
    {
        super(identity);
    }

    public static register(): Customer
    {
        return new Customer(Identity.pending());
    }
}

/** The error `createIdentity` throws, failing the test when it throws none. */
function refusalOf(createIdentity: () => unknown): InvalidEntityKeyError
{
    try
    {
        createIdentity();
    }
    catch (error)
    {
        if (error instanceof InvalidEntityKeyError)
        {
            return error;
        }

        throw error;
    }

    throw new Error("Expected the id to be refused, but it was accepted.");
}

describe("Identity.of()", () => {
    describe("a string id holding a lone surrogate is refused, since no UTF-8 boundary can carry it", () => {
        test.each([
            ["a high surrogate with no low half", "order-\uD800-7"],
            ["a low surrogate with no high half", "\uDC00"],
            ["a pair written in the wrong order", "\uDE42\uD83D"],
            ["a high surrogate at the very end", "invoice-\uD83D"],
        ])("%s", (_description, id) => {
            const refusal = refusalOf(() => Identity.of(id));

            expect(refusal.reason).toBe("lone-surrogate");
            expect(refusal.code).toBe("domain-invalid-entity-key");
            expect(refusal.name).toBe("InvalidEntityKeyError");
            expect(refusal.message).toContain("holding a lone surrogate");
            expect(refusal.message).toContain("isWellFormed()");
            expect(refusal.message).not.toContain(id);
        });
    });

    test("a string id with a complete surrogate pair is accepted as written, since the pair encodes one character", () => {
        const id = "guest-\uD83D\uDE42";
        const identity = Identity.of(id);

        expect(identity.assignment).toEqual({ state: "assigned", id });
        expect(id.length).toBe(8);
    });

    test("a numeric id that is not a safe integer is refused with its own reason, not the lone-surrogate one", () => {
        const refusal = refusalOf(() => Identity.of(2 ** 53));

        expect(refusal.reason).toBe("unsafe-integer");
        expect(refusal.message).toContain("not a safe integer");
        expect(refusal.message).not.toContain("surrogate");
    });

    test("the framework's assignment of a generated id goes through the same refusal", () => {
        const customer = Customer.register();

        const refusal = refusalOf(() => EntityIdentityProtocol.assign(customer, "\uD800"));

        expect(refusal.reason).toBe("lone-surrogate");
        expect(customer.hasId()).toBe(false);
    });
});
