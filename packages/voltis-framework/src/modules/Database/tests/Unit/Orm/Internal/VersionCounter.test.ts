import { describe, expect, test } from "bun:test";

import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { VersionCounter } from "#voltis/modules/Database/Orm/Internal/VersionCounter";

/**
 * The one judge of what a version is, shared by the commit planner,
 * which moves a loaded version on, and `expectVersion()`, which checks
 * the version a caller saw: an integer inside the range of an `int8`,
 * the widest a version column can be, as a number that stays exact when
 * moved on, a bigint, or the decimal digits an `int8` arrives as. A
 * caller's version comes from outside the process, so the edges of that
 * domain are pinned here: a value that passed but could never be a
 * stored version would turn malformed input into a false conflict.
 */

const INT8_MAXIMUM = 2n ** 63n - 1n;
const INT8_MINIMUM = -(2n ** 63n);

describe("VersionCounter.isVersion()", () => {
    test.each([
        ["zero", 0],
        ["one", 1],
        ["a negative number", -1],
        ["the largest int4", 2 ** 31 - 1],
        ["the largest number whose next version is still exact", Number.MAX_SAFE_INTEGER - 1],
        ["zero as a bigint", 0n],
        ["the largest int8 as a bigint", INT8_MAXIMUM],
        ["the smallest int8 as a bigint", INT8_MINIMUM],
        ["digits", "41"],
        ["digits with leading zeros", "007"],
        ["minus zero as digits", "-0"],
        ["the largest int8 as digits", "9223372036854775807"],
        ["the smallest int8 as digits", "-9223372036854775808"],
    ] as const)("accepts %s", (_case, value) => {
        expect(VersionCounter.isVersion(value)).toBe(true);
    });

    test.each([
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["the largest safe integer, whose next version is not exact", Number.MAX_SAFE_INTEGER],
        ["a number past the safe range", 2 ** 53],
        ["a bigint past the largest int8", INT8_MAXIMUM + 1n],
        ["a bigint below the smallest int8", INT8_MINIMUM - 1n],
        ["an empty string", ""],
        ["digits with a leading space", " 1"],
        ["digits with a trailing space", "1 "],
        ["digits with a plus sign", "+1"],
        ["a decimal", "1.0"],
        ["an exponent", "1e3"],
        ["hexadecimal", "0x10"],
        ["digits from another script", "٣"],
        ["digits past the largest int8", "9223372036854775808"],
        ["digits below the smallest int8", "-9223372036854775809"],
        ["twenty digits", "1".repeat(20)],
        ["twenty digits whose value fits an int8, past the cap of nineteen", `${"0".repeat(19)}1`],
        ["a minus sign and twenty digits whose value fits an int8", `-${"0".repeat(19)}1`],
        ["a megabyte of digits whose value fits an int8", `${"0".repeat(1_000_000)}1`],
        ["null", null],
        ["undefined", undefined],
        ["a boolean", true],
        ["an object", {}],
        ["an array", [1]],
    ] as const)("refuses %s", (_case, value) => {
        expect(VersionCounter.isVersion(value)).toBe(false);
    });
});

describe("VersionCounter.nextAfter()", () => {
    test.each([
        ["a number", 4, 5],
        ["a negative number", -1, 0],
        ["a bigint", 4n, 5n],
        ["digits, carrying into a new place", "9", "10"],
        ["digits of a negative version", "-1", "0"],
        ["digits of an int8 past the safe number range", "9007199254740993", "9007199254740994"],
    ] as const)("moves %s on by one, in the form it was read in", (_case, version, expectedNext) => {
        expect(VersionCounter.nextAfter(version)).toBe(expectedNext);
    });
});

describe("VersionCounter.digitsOf()", () => {
    test.each([
        ["a number", 5],
        ["a bigint", 5n],
        ["digits", "5"],
        ["digits with leading zeros", "005"],
    ] as const)("writes %s the one way an integer's digits are written", (_case, version) => {
        expect(VersionCounter.digitsOf(version)).toBe("5");
    });

    test("writes minus zero as zero, and keeps a negative sign", () => {
        expect([VersionCounter.digitsOf("-0"), VersionCounter.digitsOf(-3), VersionCounter.digitsOf("-03")]).toEqual(["0", "-3", "-3"]);
    });

    test("keeps every digit of an int8 too large for a number", () => {
        expect(VersionCounter.digitsOf("9223372036854775807")).toBe("9223372036854775807");
    });
});

describe("VersionCounter.requireVersion()", () => {
    const version = { columnPropertyName: "revision", repositoryName: "LedgerRepository" } as const;

    test("hands back a version as it was read", () => {
        expect(VersionCounter.requireVersion("41", version, "a row of table 'ledgers'")).toBe("41");
    });

    test.each([
        ["NULL", null],
        ["a decimal read as a string", "1.5"],
    ] as const)("refuses %s with RepositoryDefinitionError, naming the repository, the column and the object", (_case, storedValue) => {
        let refusal: unknown = null;

        try
        {
            VersionCounter.requireVersion(storedValue, version, "a row of table 'ledgers'");
        }
        catch (failure)
        {
            refusal = failure;
        }

        expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
        expect((refusal as RepositoryDefinitionError).repositoryName).toBe("LedgerRepository");
        expect((refusal as Error).message).toContain("its table's versionColumn 'revision' holds no integer for a row of table 'ledgers'");
    });
});

describe("VersionCounter.describeKind()", () => {
    test.each([
        ["a fraction", 1.5, "a number that is not a safe integer"],
        ["the largest safe integer", Number.MAX_SAFE_INTEGER, "the largest safe integer, whose next version would not be exact"],
        ["a bigint", 2n ** 64n, "a bigint outside the range of an int8"],
        ["a string", "abc", "a string that is not the decimal digits of an integer in the range of an int8"],
        ["undefined", undefined, "undefined"],
        ["null", null, "null"],
        ["a boolean", false, "a boolean"],
        ["a symbol", Symbol("version"), "a symbol"],
        ["a function", (): number => 1, "a function"],
        ["an object", { version: "abc" }, "an object"],
    ] as const)("names %s by its kind, never by its value", (_case, value, expectedKind) => {
        expect(VersionCounter.describeKind(value)).toBe(expectedKind);
    });
});
