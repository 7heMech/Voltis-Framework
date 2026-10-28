import { describe, expect, test } from "bun:test";

import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryOptionValidator } from "@voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import { TimerDelayCeiling } from "@voltis/modules/Database/Internal/TimerDelayCeiling";

/**
 * Every per-call numeric option is validated to its HONEST domain,
 * never merely to `typeof`. The safe-integer floor is the one that
 * matters: `Number.isInteger(1e21)` is true, but the value has long
 * since lost integer precision and stringifies to exponential
 * notation, so anything that consumed it would silently drop it.
 */

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the validator to throw QueryBuildError, but it returned");
}

describe("QueryOptionValidator", () => {
    describe("requireNonNegativeSafeInteger()", () => {
        test.each([0, 1, Number.MAX_SAFE_INTEGER])("accepts %p and returns it", (value) => {
            expect(QueryOptionValidator.requireNonNegativeSafeInteger(value, "limit")).toBe(value);
        });

        test.each([
            ["a negative number", -1],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["a value past the safe-integer ceiling", 2 ** 53],
            ["a value that stringifies to exponential notation", 1e21],
        ])("refuses %s, echoing what it received", (_label, value) => {
            const error = captureQueryBuildError(() => QueryOptionValidator.requireNonNegativeSafeInteger(value, "limit"));

            expect(error.message).toContain("limit takes a non-negative safe integer — received");
            expect(error.message).toContain(String(value));
        });

        test("the echo of 1e21 is the exponential form the wire would have dropped", () => {
            expect(captureQueryBuildError(() => QueryOptionValidator.requireNonNegativeSafeInteger(1e21, "limit")).message)
                .toContain("1e+21");
        });

        test("negative zero is accepted — it IS zero", () => {
            expect(QueryOptionValidator.requireNonNegativeSafeInteger(-0, "limit")).toBe(-0);
        });
    });

    describe("requirePositiveSafeInteger()", () => {
        test("accepts one and the safe-integer ceiling", () => {
            expect(QueryOptionValidator.requirePositiveSafeInteger(1, "size")).toBe(1);
            expect(QueryOptionValidator.requirePositiveSafeInteger(Number.MAX_SAFE_INTEGER, "size")).toBe(Number.MAX_SAFE_INTEGER);
        });

        test.each([
            ["zero", 0],
            ["a negative number", -1],
            ["a fraction", 0.5],
            ["NaN", Number.NaN],
        ])("refuses %s", (_label, value) => {
            expect(captureQueryBuildError(() => QueryOptionValidator.requirePositiveSafeInteger(value, "size")).message)
                .toContain("size takes a positive safe integer — received");
        });
    });

    describe("requireTimerDelayOrNull()", () => {
        test("null is the window turned OFF, and is accepted as itself", () => {
            expect(QueryOptionValidator.requireTimerDelayOrNull(null, "idleTimeoutMs")).toBeNull();
        });

        test("a delay AT the timer ceiling is accepted; one past it is refused, naming why", () => {
            expect(QueryOptionValidator.requireTimerDelayOrNull(TimerDelayCeiling.MAXIMUM_DELAY_MS, "idleTimeoutMs"))
                .toBe(TimerDelayCeiling.MAXIMUM_DELAY_MS);

            const error = captureQueryBuildError(() =>
                QueryOptionValidator.requireTimerDelayOrNull(TimerDelayCeiling.MAXIMUM_DELAY_MS + 1, "idleTimeoutMs")
            );

            expect(error.message).toContain("the window is a JavaScript timer and a longer delay would fire at once");
        });

        test("zero is refused as a non-positive delay, never read as 'off'", () => {
            expect(captureQueryBuildError(() => QueryOptionValidator.requireTimerDelayOrNull(0, "idleTimeoutMs")).message)
                .toContain("idleTimeoutMs takes a positive safe integer");
        });
    });

    describe("requireNonEmptyText()", () => {
        test("accepts a non-empty string and returns it", () => {
            expect(QueryOptionValidator.requireNonEmptyText("tenant-a", "scope")).toBe("tenant-a");
        });

        test("names an EMPTY string as such, rather than as its type", () => {
            expect(captureQueryBuildError(() => QueryOptionValidator.requireNonEmptyText("", "scope")).message)
                .toContain("scope takes a non-empty string — received an empty string");
        });

        test.each([
            ["a number", 1, "number"],
            ["null", null, "object"],
            ["undefined", undefined, "undefined"],
        ])("names the type of %s", (_label, value, typeName) => {
            expect(captureQueryBuildError(() => QueryOptionValidator.requireNonEmptyText(value, "scope")).message)
                .toContain(`scope takes a non-empty string — received ${typeName}`);
        });
    });

    describe("requireBoolean()", () => {
        test.each([true, false])("accepts %p", (value) => {
            expect(QueryOptionValidator.requireBoolean(value, "when()")).toBe(value);
        });

        test.each([
            ["zero", 0, "number"],
            ["a string", "true", "string"],
            ["null", null, "null"],
            ["undefined", undefined, "undefined"],
        ])("refuses %s, naming its kind — null as null, not as typeof's object — and points at the presence pair", (_label, value, kindName) => {
            const error = captureQueryBuildError(() => QueryOptionValidator.requireBoolean(value as never, "when()"));

            expect(error.message).toContain(`when() takes a boolean — received ${kindName};`);
            expect(error.message).toContain("test a value's presence with whenPresent() / whenAbsent()");
        });
    });

    describe("requireMemberOf()", () => {
        test("accepts a declared member and returns it", () => {
            expect(QueryOptionValidator.requireMemberOf(CursorProtection, "signed", "cursor")).toBe(CursorProtection.Signed);
        });

        test("refuses a value outside the vocabulary, listing every member", () => {
            const error = captureQueryBuildError(() => QueryOptionValidator.requireMemberOf(CursorProtection, "plaintext", "cursor"));

            expect(error.message).toContain("cursor takes one of");
            expect(error.message).toContain("'encrypted'");
            expect(error.message).toContain("'plain'");
        });

        test.each([
            ["a number", 1],
            ["an inherited key", "toString"],
            ["a prototype key", "__proto__"],
        ])("refuses %s — membership is by value, so no inherited key can pass", (_label, value) => {
            expect(captureQueryBuildError(() => QueryOptionValidator.requireMemberOf(CursorProtection, value, "cursor")).message)
                .toContain("cursor takes one of");
        });
    });

    describe("requireCursorToken()", () => {
        test("accepts a string and returns it", () => {
            expect(QueryOptionValidator.requireCursorToken("abc", "after")).toBe("abc");
        });

        test.each([
            ["a number", 1],
            ["an object", {}],
            ["null", null],
        ])("refuses %s, naming where a cursor comes from", (_label, value) => {
            const error = captureQueryBuildError(() => QueryOptionValidator.requireCursorToken(value, "after"));

            expect(error.message).toContain("after takes a cursor minted by paginate() — received");
        });
    });
});
