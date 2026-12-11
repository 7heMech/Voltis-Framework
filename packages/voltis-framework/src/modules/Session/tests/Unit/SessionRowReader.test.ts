import { describe, expect, test } from "bun:test";

import { SessionRowReader } from "#voltis/modules/Session/Drivers/Database/SessionRowReader";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionToken } from "#voltis/modules/Session/Internal/SessionToken";
import type { StoredSessionRow } from "#voltis/modules/Session/Types/StoredSessionRow";

/**
 * A stored session row comes from outside the process: other code may
 * have written it, or someone edited it by hand. The row reader judges
 * every field and rebuilds the record from the fields it passed, and a
 * row it refuses is a session that cannot be read, never a failed
 * request. Each case pins the field a refusal names.
 */

const MAXIMUM_EPOCH_MS = 8_640_000_000_000_000;

function storedRow(overrides: Partial<Record<keyof StoredSessionRow, unknown>> = {}): StoredSessionRow
{
    return {
        id: "0193c2a1-8f3e-7c2a-9b1d-4e5f6a7b8c9d",
        tokenHash: SessionToken.issue().hash,
        userId: "42",
        payload: { "cart.coupon": "SPRING" },
        ipAddress: "203.0.113.9",
        userAgent: "Mozilla/5.0",
        createdAtMs: "1700000000000",
        lastActivityAtMs: "1700000100000",
        expiresAtMs: "1800000000000",
        ...overrides,
    };
}

function refusedField(row: StoredSessionRow, userIdType: SessionUserIdType = SessionUserIdType.Bigint): string | null
{
    const reading = SessionRowReader.read(row, userIdType);

    return reading.outcome === "refused" ? reading.field : null;
}

describe("SessionRowReader — a row it reads", () =>
{
    test("every field is rebuilt into the record: a bigint user id as a number, and the times as instants", () =>
    {
        const row = storedRow();
        const reading = SessionRowReader.read(row, SessionUserIdType.Bigint);

        expect(reading.outcome).toBe("read");

        if (reading.outcome !== "read")
        {
            throw new Error("unreachable: the outcome is pinned above");
        }

        expect(reading.record.userId).toBe(42);
        expect(reading.record.tokenHash).toBe(row.tokenHash as string);
        expect(reading.record.values).toEqual({ "cart.coupon": "SPRING" });
        expect(reading.record.createdAt.toEpochMilliseconds()).toBe(1_700_000_000_000);
        expect(reading.record.expiresAt.toEpochMilliseconds()).toBe(1_800_000_000_000);
    });

    test("a guest's row, with no user, no address and no user agent, is read", () =>
    {
        expect(SessionRowReader.read(storedRow({ userId: null, ipAddress: null, userAgent: null }), SessionUserIdType.Bigint).outcome).toBe("read");
    });

    test("the largest safe user id, a negative one, times before 1970 and at the furthest an instant reaches are read", () =>
    {
        for (const overrides of [
            { userId: String(Number.MAX_SAFE_INTEGER) },
            { userId: "-5" },
            { createdAtMs: "-1" },
            { expiresAtMs: String(MAXIMUM_EPOCH_MS) },
        ])
        {
            expect([overrides, SessionRowReader.read(storedRow(overrides), SessionUserIdType.Bigint).outcome]).toEqual([overrides, "read"]);
        }
    });

    test("a uuid user id is read as it is stored", () =>
    {
        const reading = SessionRowReader.read(storedRow({ userId: "0193c2a1-8f3e-7c2a-9b1d-aaaaaaaaaaaa" }), SessionUserIdType.Uuid);

        expect(reading.outcome === "read" && reading.record.userId).toBe("0193c2a1-8f3e-7c2a-9b1d-aaaaaaaaaaaa");
    });
});

describe("SessionRowReader — a row it refuses, by the field it refuses", () =>
{
    const REFUSALS: readonly (readonly [string, Partial<Record<keyof StoredSessionRow, unknown>>, string, SessionUserIdType?])[] = [
        ["an id that is not a uuid", { id: "not-a-uuid" }, "id"],
        ["an id in upper case, which the database never writes", { id: "0193C2A1-8F3E-7C2A-9B1D-4E5F6A7B8C9D" }, "id"],
        ["a token hash of the wrong length", { tokenHash: "ab".repeat(63) }, "token_hash"],
        ["a token hash in upper case", { tokenHash: "A".repeat(128) }, "token_hash"],
        ["a token hash that is not text", { tokenHash: 42 }, "token_hash"],
        ["a bigint user id past 2^53, which reads back as text", { userId: "9007199254740993" }, "user_id"],
        ["a bigint user id that is not digits", { userId: "42abc" }, "user_id"],
        ["a bigint user id with a fraction", { userId: "4.2" }, "user_id"],
        ["a bigint user id read as a number", { userId: 42 }, "user_id"],
        ["a uuid user id that is not a uuid", { userId: "42" }, "user_id", SessionUserIdType.Uuid],
        ["a payload that is a list", { payload: ["cart.coupon"] }, "payload"],
        ["a payload that is null", { payload: null }, "payload"],
        ["a payload that is text", { payload: "{\"cart.coupon\":\"SPRING\"}" }, "payload"],
        ["an address that is not text", { ipAddress: 7 }, "ip_address"],
        ["a user agent that is not text", { userAgent: ["Mozilla"] }, "user_agent"],
        ["a creation time stored as infinity, which arrives as null", { createdAtMs: null }, "created_at"],
        ["a last activity that is not digits", { lastActivityAtMs: "soon" }, "last_activity_at"],
        ["a deadline past what an instant can hold", { expiresAtMs: String(MAXIMUM_EPOCH_MS + 1) }, "expires_at"],
        ["a deadline past 2^53", { expiresAtMs: "9007199254740993" }, "expires_at"],
        ["a deadline with a fraction", { expiresAtMs: "1800000000000.5" }, "expires_at"],
    ];

    for (const [label, overrides, field, userIdType] of REFUSALS)
    {
        test(`${label} is refused, naming ${field}`, () =>
        {
            expect(refusedField(storedRow(overrides), userIdType ?? SessionUserIdType.Bigint)).toBe(field);
        });
    }

    test("the first field refused is the one named, in the order the reader judges them", () =>
    {
        expect(refusedField(storedRow({ id: "bad", tokenHash: "bad", payload: null }))).toBe("id");
    });
});

describe("SessionRowReader — what it leaves for later", () =>
{
    test("the stored values are checked to be one object and left encoded, each judged only when it is read", () =>
    {
        const reading = SessionRowReader.read(storedRow({ payload: { "cart.items": { $voltis: "money", value: "5" } } }), SessionUserIdType.Bigint);

        expect(reading.outcome).toBe("read");
    });

    test("an address or a user agent edited to hold control characters is read as text: the commands sanitise it, and a page renders it as untrusted", () =>
    {
        const reading = SessionRowReader.read(storedRow({ userAgent: "Mozilla\x1b[31m", ipAddress: "not an address" }), SessionUserIdType.Bigint);

        expect(reading.outcome).toBe("read");
    });
});
