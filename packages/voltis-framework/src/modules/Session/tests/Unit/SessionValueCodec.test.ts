import { afterEach, describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { SessionValueError } from "#voltis/modules/Session/Errors/SessionValueError";
import { SessionValueCodec } from "#voltis/modules/Session/Payload/SessionValueCodec";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { Basket } from "#voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * The session's binding of `PlainDataCodec`: what a request stores, and
 * what a later request reads back, one key's value at a time. The walk's
 * own rules are pinned in Utilities and through Job's binding. Here: the
 * error a refusal becomes, the two extensions the session passes, and
 * that reading back never throws and never hands out a value that can be
 * changed in place.
 */

const SECRET = "SECRET-91c2";

function valueRefusal(work: () => unknown): SessionValueError
{
    return FailureCapture.thrown(work, SessionValueError);
}

describe("SessionValueCodec.encode() — what a request stores", () =>
{
    test("a refusal names the stored key, the path inside the value and the reason, and never repeats the value", () =>
    {
        const refusal = valueRefusal(() => SessionValueCodec.encode("cart.items", [{ sku: "A" }, { note: `${SECRET}\x00` }]));

        expect(refusal.storedKey).toBe("cart.items");
        expect(refusal.path).toBe("cart.items[1].note");
        expect(refusal.reason).toBe("nul");
        expect(refusal.code).toBe("session-value-invalid");
        expect(refusal.message).toBe("A session cannot store cart.items[1].note: it holds a NUL character, which a database cannot store in a document.");
        expect(refusal.message).not.toContain(SECRET);
        expect(refusal.description).toBe("it holds a NUL character, which a database cannot store in a document.");
    });

    test("the temporal values are carried, tagged, and anything else with a class is refused", () =>
    {
        expect(SessionValueCodec.encode("visit.at", Instant.fromIso("2026-11-16T12:00:00.000Z"))).toEqual({ $voltis: "instant", value: "2026-11-16T12:00:00.000Z" });
        expect(valueRefusal(() => SessionValueCodec.encode("visit.on", new Date(0))).reason).toBe("date");
        expect(valueRefusal(() => SessionValueCodec.encode("visit.tags", new Set(["a"]))).reason).toBe("collection");
    });

    test("the key that tags a value is refused, so a stored value can never pose as a tagged one", () =>
    {
        const refusal = valueRefusal(() => SessionValueCodec.encode("profile.data", { $voltis: "instant", value: "x" }));

        expect(refusal.reason).toBe("reserved-key");
        expect(refusal.path).toBe("profile.data.$voltis");
    });

    describe("an object the ORM handed out", () =>
    {
        const boundDatabases: FakeOrmDatabase[] = [];

        afterEach(async () =>
        {
            for (const database of boundDatabases.splice(0))
            {
                await database.release();
            }
        });

        test("is refused by its extension's own reason, before anything else reads it, at any depth", async () =>
        {
            boundDatabases.push(FakeOrmDatabase.bind());

            await runInTestRequestScope(async () =>
            {
                const refusal = valueRefusal(() => SessionValueCodec.encode("cart.saved", { baskets: [Basket.create("weekly shop")] }));

                expect(refusal.reason).toBe("request-owned");
                expect(refusal.path).toBe("cart.saved.baskets[0]");
                expect(refusal.message).toContain("Carry its id");
            });
        });
    });
});

describe("SessionValueCodec.decode() — what a later request reads back", () =>
{
    test("a stored value comes back equal, with the two changes a store makes: -0 as 0, and keys in sorted order", () =>
    {
        const stored = SessionValueCodec.encode("cart.state", { zeta: 1, alpha: -0, middle: [{ b: 2, a: 1 }] });
        const decoding = SessionValueCodec.decode("cart.state", JSON.parse(JSON.stringify(stored)));

        expect(decoding.outcome).toBe("decoded");

        const value = (decoding.outcome === "decoded" ? decoding.value : null) as Record<string, unknown>;

        expect(Object.keys(value)).toEqual(["alpha", "middle", "zeta"]);
        expect(Object.is(value["alpha"], 0)).toBe(true);
        expect(Object.keys((value["middle"] as Record<string, unknown>[])[0] as object)).toEqual(["a", "b"]);
    });

    test("what it hands back is frozen at every depth, so a value read from a session cannot be changed in place", () =>
    {
        const decoding = SessionValueCodec.decode("cart.items", [{ sku: "A", tags: ["x"] }]);
        const items = (decoding.outcome === "decoded" ? decoding.value : null) as { sku: string; tags: string[] }[];

        expect(Object.isFrozen(items)).toBe(true);
        expect(Object.isFrozen(items[0])).toBe(true);
        expect(Object.isFrozen(items[0]?.tags)).toBe(true);
        expect(() =>
        {
            (items[0] as { sku: string }).sku = "B";
        }).toThrow();
    });

    test("a temporal value is rebuilt as its own class", () =>
    {
        const decoding = SessionValueCodec.decode("visit.on", SessionValueCodec.encode("visit.on", LocalDate.of(2026, 11, 16)));

        expect(decoding.outcome === "decoded" && decoding.value instanceof LocalDate).toBe(true);
    });

    test("a stored value it cannot read is answered as undecodable with the reason, never thrown", () =>
    {
        const UNREADABLE: readonly (readonly [string, unknown, string])[] = [
            ["a tag no extension knows", { $voltis: "money", value: "5" }, "unknown-tag"],
            ["a tagged value with unreadable text", { $voltis: "instant", value: "not a time" }, "malformed-tagged-value"],
            ["an own __proto__ key", JSON.parse('{"nested": {"__proto__": {"isAdmin": true}}}'), "dangerous-key"],
            ["a constructor.prototype shape", { constructor: { prototype: { polluted: true } } }, "dangerous-key"],
        ];

        for (const [label, stored, reason] of UNREADABLE)
        {
            expect([label, SessionValueCodec.decode("profile.data", stored)]).toEqual([label, { outcome: "undecodable", reason: reason }]);
        }
    });
});
