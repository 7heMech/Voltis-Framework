import { describe, expect, test } from "bun:test";

import { DebugSqlRenderer } from "#voltis/modules/Database/Query/Execution/DebugSqlRenderer";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * The one surface that renders VALUES into SQL text, for a developer's
 * eyes alone. Two properties matter: every literal it writes is one a
 * server would parse back to the same value, and a `$n` that is not a
 * placeholder — inside a string, an identifier, a comment or a dollar
 * quote — is left exactly as it was. The renderer never scans for
 * itself; it reads the lexer's spans, which is why there is no second
 * grammar to drift.
 */

const renderer = new DebugSqlRenderer();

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

    throw new Error("expected the render to throw QueryBuildError, but it returned");
}

function rendered(text: string, parameters: readonly DatabaseValue[]): string
{
    return renderer.render({ text, parameters });
}

describe("DebugSqlRenderer", () => {
    describe("renderLiteral() per value kind", () => {
        test.each([
            ["null", null, "null"],
            ["a number", 5, "5"],
            ["a negative zero", -0, "0"],
            ["a bigint past the safe range", 9_007_199_254_740_993n, "9007199254740993"],
            ["true", true, "true"],
            ["false", false, "false"],
        ])("%s renders as %p", (_label, value, expected) => {
            expect(renderer.renderLiteral(value as DatabaseValue)).toBe(expected);
        });

        test("a string is quoted, and an embedded quote is DOUBLED so it cannot end the literal early", () => {
            expect(renderer.renderLiteral("it's")).toBe("'it''s'");
        });

        test.each([
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["-Infinity", Number.NEGATIVE_INFINITY],
        ])("%s renders as a quoted float literal — the digits form would not parse", (_label, value) => {
            expect(renderer.renderLiteral(value)).toBe(`'${String(value)}'::float8`);
        });

        test.each([
            ["an Instant", Instant.fromEpochMilliseconds(1_700_000_000_123), "'2023-11-14T22:13:20.123Z'::timestamptz"],
            ["a LocalDateTime", LocalDateTime.of(2026, 9, 10, 12, 30, 45, 123), "'2026-09-10T12:30:45.123'::timestamp"],
            ["a LocalDate", LocalDate.of(2026, 9, 10), "'2026-09-10'::date"],
            ["a LocalTime", LocalTime.of(12, 30, 45, 123), "'12:30:45.123'::time"],
        ])("%s renders at millisecond precision under its own cast", (_label, value, expected) => {
            expect(renderer.renderLiteral(value as DatabaseValue)).toBe(expected);
        });

        test("a plain Date renders as a timestamptz — it IS an instant", () => {
            expect(renderer.renderLiteral(new Date(1_700_000_000_123))).toBe("'2023-11-14T22:13:20.123Z'::timestamptz");
        });

        test.each([
            ["a byte array", new Uint8Array([1, 255]), "'\\x01ff'::bytea"],
            ["an EMPTY byte array", new Uint8Array([]), "'\\x'::bytea"],
        ])("%s renders in hex under a bytea cast", (_label, value, expected) => {
            expect(renderer.renderLiteral(value)).toBe(expected);
        });

        test("an empty array renders as the empty-array literal, not as an empty constructor", () => {
            expect(renderer.renderLiteral([])).toBe("'{}'");
        });

        test("a populated array renders each element through the same rules", () => {
            expect(renderer.renderLiteral([1, "a", null])).toBe("array[1, 'a', null]");
        });

        test("a nested array recurses", () => {
            expect(renderer.renderLiteral([[1, 2], [3]])).toBe("array[array[1, 2], array[3]]");
        });

        test("a document renders as a quoted jsonb literal, its own quotes doubled", () => {
            expect(renderer.renderLiteral({ a: "it's", b: [1] })).toBe("'{\"a\":\"it''s\",\"b\":[1]}'::jsonb");
        });
    });

    describe("render() replaces only what the lexer calls a placeholder", () => {
        test("each placeholder takes its own parameter, by 1-based position", () => {
            expect(rendered("select * from t where a = $1 and b = $2", ["x", 5]))
                .toBe("select * from t where a = 'x' and b = 5");
        });

        test.each([
            ["inside a string literal", "select '$1' , $1", "select '$1' , 'x'"],
            ["inside a quoted identifier", "select \"$1\", $1", "select \"$1\", 'x'"],
            ["inside a dollar quote", "select $$ $1 $$, $1", "select $$ $1 $$, 'x'"],
            ["inside a TAGGED dollar quote", "select $tag$ $1 $tag$, $1", "select $tag$ $1 $tag$, 'x'"],
        ])("a $n %s is left untouched", (_label, text, expected) => {
            expect(rendered(text, ["x"])).toBe(expected);
        });

        test("a $n inside a line comment is left untouched, while one before it is replaced", () => {
            expect(rendered("select $1 -- $2\n, $1", ["x"])).toBe("select 'x' -- $2\n, 'x'");
        });

        test("$10 and $1 are told apart — replacement is by span, not by textual prefix", () => {
            expect(rendered("select $10, $1", ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]))
                .toBe("select 'j', 'a'");
        });

        test("one parameter used twice renders at both places", () => {
            expect(rendered("select $1, $1", ["x"])).toBe("select 'x', 'x'");
        });

        test("a statement with no placeholder is returned as it was", () => {
            expect(rendered("select 1", [])).toBe("select 1");
        });

        test("a placeholder past the parameter count fails loud, naming both numbers", () => {
            const error = captureQueryBuildError(() => rendered("select $2", ["only"]));

            expect(error.message).toContain("the statement names placeholder $2 but carries 1 parameter(s)");
        });

        test("a rendered value that itself looks like a placeholder is not re-scanned", () => {
            // Replacement walks the lexer's spans from the END, so a
            // literal it writes is never re-read as a placeholder.
            expect(rendered("select $1, $2", ["$2", "second"])).toBe("select '$2', 'second'");
        });
    });
});
