import { describe, expect, test } from "bun:test";

import { AuthValueDomain } from "#voltis/modules/Auth/Internal/AuthValueDomain";
import { ImpersonationState } from "#voltis/modules/Auth/Internal/ImpersonationState";
import type { ImpersonationStateReading } from "#voltis/modules/Auth/Types/ImpersonationStateReading";
import { ColumnValueDomain } from "#voltis/modules/Database/Schema/ColumnValueDomain";
import { Instant } from "#voltis/modules/DateTime/Instant";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * The record a session keeps while its user is signed in as another
 * user. It is the only thing that makes a request act as the other user,
 * and it is read back from a stored session row, which is outside the
 * process: a row edited by hand, or written by an older build, can hold
 * anything. So every field is judged against what its use can carry,
 * and the value used is rebuilt from the five fields alone. These cases
 * hand `ImpersonationState.readingOf()` each field out of its domain in
 * turn, values that are no record at all, and fields hidden on a
 * prototype, and pin that none of them is ever read as an impersonation,
 * nor as "no impersonation", which the loader would treat as harmless.
 */

/** Ten seconds past noon on 16 November 2026, in milliseconds since 1970. */
const STARTED_AT_MS = Instant.fromIso("2026-11-16T12:00:10.000Z").toEpochMilliseconds();

const ONE_HOUR_MS = 60 * 60 * 1000;

const LATEST_MS = AuthValueDomain.MAXIMUM_EPOCH_MS;

const IMPERSONATOR_UUID = "0b1e8c52-6d0a-4c4f-9d7e-2a3b4c5d6e7f";

const TARGET_UUID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

/** Whether `candidate` is an id a `bigint` key column can be compared with, as the users table judges it. */
function isBigintUserId(candidate: unknown): candidate is SessionUserId
{
    return ColumnValueDomain.judgeKeyInput(candidate, "int8") === "readable";
}

/** Whether `candidate` is an id a uuid key column can be compared with, as the users table judges it. */
function isUuidUserId(candidate: unknown): candidate is SessionUserId
{
    return ColumnValueDomain.judgeKeyInput(candidate, "uuid") === "readable";
}

/** A stored record as the framework writes it, for user 1 signed in as user 2, with `changes` over it. */
function storedRecord(changes: Readonly<Record<string, unknown>> = {}): Record<string, unknown>
{
    return {
        impersonatorId: 1,
        userId: 2,
        startedAtMs: STARTED_AT_MS,
        maxDurationMs: ONE_HOUR_MS,
        readOnly: true,
        ...changes,
    };
}

/** `storedRecord()` with `fieldName` left out. */
function storedRecordWithout(fieldName: string): Record<string, unknown>
{
    const remainingFields = storedRecord();

    Reflect.deleteProperty(remainingFields, fieldName);

    return remainingFields;
}

/** The impersonation a reading holds. Fails the case when it holds none. */
function heldImpersonation(reading: ImpersonationStateReading): Extract<ImpersonationStateReading, { readonly state: "held" }>["impersonation"]
{
    if (reading.state !== "held")
    {
        throw new Error(`expected the record to be held, and it was read as ${reading.state}`);
    }

    return reading.impersonation;
}

describe("ImpersonationState.readingOf() — a record every field of which is in its domain", () =>
{
    test("is held, with both ids, when it began, how long it may last, whether it is read-only, and when it ends by itself", () =>
    {
        const impersonation = heldImpersonation(ImpersonationState.readingOf(storedRecord(), isBigintUserId));

        expect(impersonation.impersonatorId).toBe(1);
        expect(impersonation.userId).toBe(2);
        expect(impersonation.startedAt.toEpochMilliseconds()).toBe(STARTED_AT_MS);
        expect(impersonation.maxDurationMs).toBe(ONE_HOUR_MS);
        expect(impersonation.endsAt.toEpochMilliseconds()).toBe(STARTED_AT_MS + ONE_HOUR_MS);
        expect(impersonation.isReadOnly).toBe(true);
    });

    test("a record whose read-only field is false is held as one that allows writes", () =>
    {
        expect(heldImpersonation(ImpersonationState.readingOf(storedRecord({ readOnly: false }), isBigintUserId)).isReadOnly).toBe(false);
    });

    test("ids held as the text of an integer are read for a bigint key, as a session stores an id it was given as text", () =>
    {
        const impersonation = heldImpersonation(ImpersonationState.readingOf(storedRecord({ impersonatorId: "1", userId: "2" }), isBigintUserId));

        expect(impersonation.impersonatorId).toBe("1");
        expect(impersonation.userId).toBe("2");
    });

    test("a record of two uuids is held for a uuid key", () =>
    {
        const impersonation = heldImpersonation(
            ImpersonationState.readingOf(storedRecord({ impersonatorId: IMPERSONATOR_UUID, userId: TARGET_UUID }), isUuidUserId)
        );

        expect(impersonation.impersonatorId).toBe(IMPERSONATOR_UUID);
        expect(impersonation.userId).toBe(TARGET_UUID);
    });

    test("the shortest time limit, one millisecond, from the first moment a time can hold, is held", () =>
    {
        const impersonation = heldImpersonation(ImpersonationState.readingOf(storedRecord({ startedAtMs: 0, maxDurationMs: 1 }), isBigintUserId));

        expect(impersonation.endsAt.toEpochMilliseconds()).toBe(1);
    });

    test("a start and a time limit that end exactly at the latest time an instant can hold are held", () =>
    {
        const impersonation = heldImpersonation(
            ImpersonationState.readingOf(storedRecord({ startedAtMs: LATEST_MS - ONE_HOUR_MS, maxDurationMs: ONE_HOUR_MS }), isBigintUserId)
        );

        expect(impersonation.endsAt.toEpochMilliseconds()).toBe(LATEST_MS);
    });
});

describe("ImpersonationState.readingOf() — the value handed back is rebuilt from the record's five fields", () =>
{
    // A reader acts on what it is handed, so a field a tampered row adds
    // beside the five, under the very names the value is read by, must
    // never reach it: a stored `endsAt` far in the future would keep the
    // impersonation going past its limit, and a stored `isReadOnly`
    // would unlock writes.
    test("an end time and a read-only flag stored beside the record are ignored, and its own fields decide both", () =>
    {
        const farFuture = Instant.fromIso("2099-01-01T00:00:00.000Z");
        const reading = ImpersonationState.readingOf(storedRecord({ endsAt: farFuture, isReadOnly: false, startedAt: farFuture }), isBigintUserId);
        const impersonation = heldImpersonation(reading);

        expect(impersonation.endsAt.toEpochMilliseconds()).toBe(STARTED_AT_MS + ONE_HOUR_MS);
        expect(impersonation.startedAt.toEpochMilliseconds()).toBe(STARTED_AT_MS);
        expect(impersonation.isReadOnly).toBe(true);
    });

    test("holds exactly the six fields a reader uses, and is never the stored object itself", () =>
    {
        const stored = storedRecord({ reason: "kept out of the session", extra: { nested: true } });
        const impersonation = heldImpersonation(ImpersonationState.readingOf(stored, isBigintUserId));

        expect(Object.keys(impersonation).toSorted()).toEqual(["endsAt", "impersonatorId", "isReadOnly", "maxDurationMs", "startedAt", "userId"]);
        expect(impersonation).not.toBe(stored);
    });
});

describe("ImpersonationState.readingOf() — nothing stored", () =>
{
    test("no value under the record's key is read as no impersonation", () =>
    {
        expect(ImpersonationState.readingOf(undefined, isBigintUserId)).toEqual({ state: "absent" });
    });
});

describe("ImpersonationState.readingOf() — a stored value that is no record", () =>
{
    // Each of these is present, so it is never read as "absent": the
    // loader removes an invalid record and logs it, and would leave an
    // absent one alone.
    test.each([
        ["null", null],
        ["a string", "not a record"],
        ["a number", 42],
        ["true", true],
        ["a bigint", 1n],
        ["an empty array", []],
        ["an array that also carries the record's fields", Object.assign([], storedRecord())],
        ["a function that carries the record's fields", Object.assign(() => undefined, storedRecord())],
    ])("%s is invalid", (_label, storedValue) =>
    {
        expect(ImpersonationState.readingOf(storedValue, isBigintUserId)).toEqual({ state: "invalid" });
    });
});

describe("ImpersonationState.readingOf() — one field out of its domain, every other in it", () =>
{
    test.each([
        ["left out", undefined],
        ["null", null],
        ["text that is no integer", "admin"],
        ["empty text", ""],
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["one past the largest bigint key, as text", "9223372036854775808"],
        ["one below the smallest bigint key, as text", "-9223372036854775809"],
        ["true", true],
        ["an object", { id: 1 }],
        ["an array holding the id", [1]],
    ])("an impersonator id that is %s makes the record invalid", (_label, impersonatorId) =>
    {
        const stored = impersonatorId === undefined ? storedRecordWithout("impersonatorId") : storedRecord({ impersonatorId: impersonatorId });

        expect(ImpersonationState.readingOf(stored, isBigintUserId)).toEqual({ state: "invalid" });
    });

    test.each([
        ["left out", undefined],
        ["null", null],
        ["text that is no integer", "ada"],
        ["a fraction", 2.5],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["one past the largest bigint key, as text", "9223372036854775808"],
        ["false", false],
        ["an object", { id: 2 }],
    ])("an id of the user signed in as that is %s makes the record invalid", (_label, userId) =>
    {
        const stored = userId === undefined ? storedRecordWithout("userId") : storedRecord({ userId: userId });

        expect(ImpersonationState.readingOf(stored, isBigintUserId)).toEqual({ state: "invalid" });
    });

    test.each([
        ["text that is no uuid", "not-a-uuid"],
        ["a uuid one character short", IMPERSONATOR_UUID.slice(0, -1)],
        ["a uuid with a character outside its alphabet", `${IMPERSONATOR_UUID.slice(0, -1)}g`],
        ["a number", 1],
    ])("for a uuid key, an impersonator id that is %s makes the record invalid", (_label, impersonatorId) =>
    {
        expect(ImpersonationState.readingOf(storedRecord({ impersonatorId: impersonatorId, userId: TARGET_UUID }), isUuidUserId))
            .toEqual({ state: "invalid" });
    });

    test.each([
        ["text that is no uuid", "not-a-uuid"],
        ["a uuid one character over", `${TARGET_UUID}0`],
        ["a number", 2],
    ])("for a uuid key, an id of the user signed in as that is %s makes the record invalid", (_label, userId) =>
    {
        expect(ImpersonationState.readingOf(storedRecord({ impersonatorId: IMPERSONATOR_UUID, userId: userId }), isUuidUserId))
            .toEqual({ state: "invalid" });
    });

    test.each([
        ["left out", undefined],
        ["null", null],
        ["the text of a number", String(STARTED_AT_MS)],
        ["not a whole number", STARTED_AT_MS + 0.5],
        ["negative", -1],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["past the largest whole number a number holds exactly", Number.MAX_SAFE_INTEGER + 1],
        ["so late that its end would pass the latest time an instant can hold", LATEST_MS - ONE_HOUR_MS + 1],
    ])("a start time that is %s makes the record invalid", (_label, startedAtMs) =>
    {
        const stored = startedAtMs === undefined ? storedRecordWithout("startedAtMs") : storedRecord({ startedAtMs: startedAtMs });

        expect(ImpersonationState.readingOf(stored, isBigintUserId)).toEqual({ state: "invalid" });
    });

    test.each([
        ["left out", undefined],
        ["null", null],
        ["nothing, zero", 0],
        ["negative", -5],
        ["not a whole number", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["the text of a number", String(ONE_HOUR_MS)],
        ["one past the latest time an instant can hold", LATEST_MS + 1],
        ["past the largest whole number a number holds exactly", Number.MAX_SAFE_INTEGER + 1],
    ])("a time limit that is %s makes the record invalid", (_label, maxDurationMs) =>
    {
        const stored = maxDurationMs === undefined ? storedRecordWithout("maxDurationMs") : storedRecord({ maxDurationMs: maxDurationMs });

        expect(ImpersonationState.readingOf(stored, isBigintUserId)).toEqual({ state: "invalid" });
    });

    test.each([
        ["left out", undefined],
        ["null", null],
        ["the text true", "true"],
        ["the text false", "false"],
        ["one", 1],
        ["zero", 0],
    ])("a read-only field that is %s, no boolean, makes the record invalid", (_label, readOnly) =>
    {
        const stored = readOnly === undefined ? storedRecordWithout("readOnly") : storedRecord({ readOnly: readOnly });

        expect(ImpersonationState.readingOf(stored, isBigintUserId)).toEqual({ state: "invalid" });
    });

    test("an id the users table's own judge refuses is never read, though it is a number of the right shape", () =>
    {
        const refusesUserTwo = (candidate: unknown): candidate is SessionUserId => isBigintUserId(candidate) && candidate !== 2;

        expect(ImpersonationState.readingOf(storedRecord(), refusesUserTwo)).toEqual({ state: "invalid" });
    });
});

describe("ImpersonationState.readingOf() — a field the record does not hold itself", () =>
{
    test.each([
        ["impersonatorId"],
        ["userId"],
        ["startedAtMs"],
        ["maxDurationMs"],
        ["readOnly"],
    ])("%s inherited from a prototype is never read, so the record is invalid", (fieldName) =>
    {
        const inherited = Object.create({ [fieldName]: storedRecord()[fieldName] }) as Record<string, unknown>;

        Object.assign(inherited, storedRecordWithout(fieldName));

        expect(ImpersonationState.readingOf(inherited, isBigintUserId)).toEqual({ state: "invalid" });
    });

    test("a whole record inherited from a prototype is invalid", () =>
    {
        expect(ImpersonationState.readingOf(Object.create(storedRecord()), isBigintUserId)).toEqual({ state: "invalid" });
    });

    // JSON.parse makes `__proto__` an own key whose value is a plain
    // object, so a stored row can try to slip a field in that way.
    test("a field written under a JSON `__proto__` key is never read, so the record is invalid", () =>
    {
        const parsed: unknown = JSON.parse(
            `{"impersonatorId":1,"userId":2,"startedAtMs":${STARTED_AT_MS},"maxDurationMs":${ONE_HOUR_MS},"__proto__":{"readOnly":false}}`
        );

        expect(ImpersonationState.readingOf(parsed, isBigintUserId)).toEqual({ state: "invalid" });
    });
});

describe("ImpersonationState.isDuration()", () =>
{
    test.each([
        ["one millisecond", 1, true],
        ["an hour", ONE_HOUR_MS, true],
        ["as long as an instant can reach from the first moment", LATEST_MS, true],
        ["zero", 0, false],
        ["negative", -1, false],
        ["not a whole number", 0.5, false],
        ["one past what an instant can reach", LATEST_MS + 1, false],
        ["past the largest whole number a number holds exactly", Number.MAX_SAFE_INTEGER + 1, false],
        ["NaN", Number.NaN, false],
        ["Infinity", Number.POSITIVE_INFINITY, false],
        ["the text of a number", "1000", false],
        ["null", null, false],
    ])("%s is %p", (_label, candidate, isDuration) =>
    {
        expect(ImpersonationState.isDuration(candidate)).toBe(isDuration);
    });
});

describe("ImpersonationState.buildImpersonation()", () =>
{
    test("works out when it ends from its start and its time limit, and keeps both ids and the mode as given", () =>
    {
        const impersonation = ImpersonationState.buildImpersonation(1, 2, STARTED_AT_MS, ONE_HOUR_MS, false);

        expect(impersonation.startedAt.toEpochMilliseconds()).toBe(STARTED_AT_MS);
        expect(impersonation.endsAt.toEpochMilliseconds()).toBe(STARTED_AT_MS + ONE_HOUR_MS);
        expect(impersonation.maxDurationMs).toBe(ONE_HOUR_MS);
        expect(impersonation.impersonatorId).toBe(1);
        expect(impersonation.userId).toBe(2);
        expect(impersonation.isReadOnly).toBe(false);
    });
});
