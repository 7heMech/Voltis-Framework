import { describe, expect, test } from "bun:test";

import { Entity, Identity, InvalidEntityKeyError } from "#voltis/modules/Domain/main";
import { EntityIdentityProtocol } from "#voltis/modules/Domain/Internal/EntityIdentityProtocol";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The identity an entity is created with: an id known now, through
 * `of()`, which accepts every well-formed string and every safe
 * integer, refusing the rest by kind and never echoing the id; a
 * pending one the database assigns; or a fresh UUIDv7.
 */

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

/** A UUID's canonical form, version 7 and the RFC 9562 variant. */
const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The creation time a UUIDv7 begins with: its first 48 bits, in milliseconds since the epoch. */
function creationMillisecondsOf(uuid: string): number
{
    return Number.parseInt(uuid.replaceAll("-", "").slice(0, 12), 16);
}

describe("Identity.of()", () => {
    describe("a string id is accepted exactly as written", () => {
        test.each([
            ["an empty string", ""],
            ["a NUL, which has a UTF-8 form", "order\x00item"],
            ["a precomposed name (NFC)", "Ren\u00E9e"],
            ["the same name decomposed (NFD)", "Rene\u0301e"],
            ["a very long id", "k".repeat(100_000)],
        ])("%s", (_description, id) => {
            const identity = Identity.of(id);

            expect(identity.isAssigned()).toBe(true);
            expect(identity.assignment).toEqual({ state: "assigned", id });
        });

        test("the two normal forms of one name stay two ids: nothing is normalised", () => {
            const composedName: string = "Ren\u00E9e";
            const decomposedName: string = "Rene\u0301e";

            // One name, two spellings: they differ until normalised.
            expect(composedName === decomposedName).toBe(false);
            expect(decomposedName.normalize("NFC")).toBe(composedName);

            expect(Identity.of(composedName).assignment).toEqual({ state: "assigned", id: composedName });
            expect(Identity.of(decomposedName).assignment).toEqual({ state: "assigned", id: decomposedName });
        });
    });

    describe("a numeric id is accepted when it is a safe integer", () => {
        test.each([
            ["zero", 0],
            ["negative zero", -0],
            ["a negative id", -42],
            ["the largest safe integer", Number.MAX_SAFE_INTEGER],
            ["the smallest safe integer", Number.MIN_SAFE_INTEGER],
        ])("%s", (_description, id) => {
            const identity = Identity.of(id);

            expect(identity.isAssigned()).toBe(true);
            expect(identity.assignment.state === "assigned" && Object.is(identity.assignment.id, id)).toBe(true);
        });
    });

    describe("every other number is refused as an unsafe integer, the message naming the kind and never the id", () => {
        test.each([
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["-Infinity", Number.NEGATIVE_INFINITY],
            ["a fraction", 1.5],
            ["a sum that misses its integer", 0.1 + 0.2],
            ["2^53, one past the largest safe integer", 2 ** 53],
            ["-(2^53), one past the smallest", -(2 ** 53)],
            ["1e21, which prints in exponent form", 1e21],
        ])("%s", (_description, id) => {
            const refusal = FailureCapture.thrown(() => Identity.of(id), InvalidEntityKeyError);

            expect(refusal.reason).toBe("unsafe-integer");
            expect(refusal.message).toContain("not a safe integer");
            expect(refusal.message).not.toContain(String(id));
        });
    });

    describe("a string id holding a lone surrogate is refused, since no UTF-8 boundary can carry it", () => {
        test.each([
            ["a high surrogate with no low half", "order-\uD800-7"],
            ["a low surrogate with no high half", "\uDC00"],
            ["a pair written in the wrong order", "\uDE42\uD83D"],
            ["a high surrogate at the very end", "invoice-\uD83D"],
        ])("%s", (_description, id) => {
            const refusal = FailureCapture.thrown(() => Identity.of(id), InvalidEntityKeyError);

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
        const refusal = FailureCapture.thrown(() => Identity.of(2 ** 53), InvalidEntityKeyError);

        expect(refusal.reason).toBe("unsafe-integer");
        expect(refusal.message).toContain("not a safe integer");
        expect(refusal.message).not.toContain("surrogate");
    });

    test("the framework's assignment of a generated id goes through the same refusal", () => {
        const customer = Customer.register();

        const refusal = FailureCapture.thrown(() => EntityIdentityProtocol.assign(customer, "\uD800"), InvalidEntityKeyError);

        expect(refusal.reason).toBe("lone-surrogate");
        expect(customer.hasId()).toBe(false);
    });
});

describe("Identity.pending()", () => {
    test("is pending, a named state rather than an id held back", () => {
        const identity = Identity.pending<number>();

        expect(identity.isAssigned()).toBe(false);
        expect(identity.assignment).toEqual({ state: "pending" });
    });
});

describe("Identity.uuid()", () => {
    test("is an assigned UUIDv7 in canonical lowercase form", () => {
        const identity = Identity.uuid();

        expect(identity.isAssigned()).toBe(true);
        expect(identity.assignment.state === "assigned" && UUID_V7_PATTERN.test(identity.assignment.id)).toBe(true);
    });

    test("begins with its creation time, which is what makes uuid keys sort by creation", () => {
        const startedAt = Date.now();
        const identity = Identity.uuid();
        const finishedAt = Date.now();

        const creationMilliseconds = identity.assignment.state === "assigned" ? creationMillisecondsOf(identity.assignment.id) : Number.NaN;

        expect(creationMilliseconds).toBeGreaterThanOrEqual(startedAt);
        expect(creationMilliseconds).toBeLessThanOrEqual(finishedAt);
    });

    test("is a different id on every call", () => {
        const ids = new Set(Array.from({ length: 1_000 }, () =>
        {
            const assignment = Identity.uuid().assignment;

            return assignment.state === "assigned" ? assignment.id : "";
        }));

        expect(ids.size).toBe(1_000);
    });
});
