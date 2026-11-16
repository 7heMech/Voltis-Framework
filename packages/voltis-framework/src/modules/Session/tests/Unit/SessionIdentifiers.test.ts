import { describe, expect, test } from "bun:test";

import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionUserIdError } from "@voltis/modules/Session/Errors/SessionUserIdError";
import { SessionIdentifiers } from "@voltis/modules/Session/Internal/SessionIdentifiers";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The checks every id handed to the session passes before any of it
 * reaches SQL. A user id the column cannot hold is a programming mistake
 * and throws; a session id that is not a uuid names no session, which is
 * what a controller handing on an id from a request needs to hear.
 */

const UUID = "0193c2a1-8f3e-7c2a-9b1d-4e5f6a7b8c9d";

describe("SessionIdentifiers.requireUserId()", () =>
{
    test("a bigint column takes a safe integer, negative and zero included", () =>
    {
        for (const userId of [0, 1, -1, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER])
        {
            expect(() => SessionIdentifiers.requireUserId(userId, SessionUserIdType.Bigint)).not.toThrow();
        }
    });

    test("-0 fits a bigint column: it is a safe integer, which the column stores as 0", () =>
    {
        expect(() => SessionIdentifiers.requireUserId(-0, SessionUserIdType.Bigint)).not.toThrow();
    });

    const REFUSED_FOR_BIGINT: readonly (readonly [string, unknown, string])[] = [
        ["2^53", 2 ** 53, "a number that is not a safe integer"],
        ["a fraction", 0.5, "a number that is not a safe integer"],
        ["NaN", Number.NaN, "a number that is not a safe integer"],
        ["negative infinity", Number.NEGATIVE_INFINITY, "a number that is not a safe integer"],
        ["digits as a string", "42", "a string"],
        ["a uuid", UUID, "a string"],
        ["a bigint", 42n, "a bigint"],
        ["a boolean", true, "a boolean"],
        ["null", null, "null"],
        ["undefined", undefined, "an undefined"],
        ["an array", [42], "an object"],
        ["a function", () => 42, "a function"],
        ["a symbol", Symbol("user"), "a symbol"],
    ];

    for (const [label, userId, receivedKind] of REFUSED_FOR_BIGINT)
    {
        test(`a bigint column refuses ${label}, described as ${receivedKind}`, () =>
        {
            const refusal = FailureCapture.thrown(() => SessionIdentifiers.requireUserId(userId, SessionUserIdType.Bigint), SessionUserIdError);

            expect(refusal.receivedKind).toBe(receivedKind);
            expect(refusal.message).toContain("the id must be an integer no larger than Number.MAX_SAFE_INTEGER.");
        });
    }

    test("a uuid column takes a uuid in either case", () =>
    {
        expect(() => SessionIdentifiers.requireUserId(UUID, SessionUserIdType.Uuid)).not.toThrow();
        expect(() => SessionIdentifiers.requireUserId(UUID.toUpperCase(), SessionUserIdType.Uuid)).not.toThrow();
    });

    const REFUSED_FOR_UUID: readonly (readonly [string, unknown, string])[] = [
        ["a uuid in braces", `{${UUID}}`, "a string that is not a uuid"],
        ["a uuid with no dashes", UUID.replaceAll("-", ""), "a string that is not a uuid"],
        ["a uuid with a trailing newline", `${UUID}\n`, "a string that is not a uuid"],
        ["a uuid with surrounding spaces", ` ${UUID} `, "a string that is not a uuid"],
        ["a truncated uuid", UUID.slice(0, -1), "a string that is not a uuid"],
        ["a uuid holding a letter past f", `${UUID.slice(0, -1)}g`, "a string that is not a uuid"],
        ["digits", 42, "a number"],
        ["the empty string", "", "a string that is not a uuid"],
    ];

    for (const [label, userId, receivedKind] of REFUSED_FOR_UUID)
    {
        test(`a uuid column refuses ${label}, described as ${receivedKind}`, () =>
        {
            const refusal = FailureCapture.thrown(() => SessionIdentifiers.requireUserId(userId, SessionUserIdType.Uuid), SessionUserIdError);

            expect(refusal.receivedKind).toBe(receivedKind);
            expect(refusal.message).toContain("the id must be a uuid string.");
        });
    }
});

describe("SessionIdentifiers.isSessionId()", () =>
{
    test("a uuid in either case could be a session's id", () =>
    {
        expect(SessionIdentifiers.isSessionId(UUID)).toBe(true);
        expect(SessionIdentifiers.isSessionId(UUID.toUpperCase())).toBe(true);
    });

    test("anything else names no session, so it never reaches SQL", () =>
    {
        for (const candidate of ["", "not-a-uuid", `${UUID}'; drop table sessions; --`, `{${UUID}}`, ` ${UUID}`, `${UUID}\x00`, 42, null, undefined, [UUID], { id: UUID }])
        {
            expect([candidate, SessionIdentifiers.isSessionId(candidate)]).toEqual([candidate, false]);
        }
    });
});
