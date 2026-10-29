import { describe, expect, test } from "bun:test";

import { ColumnValueDomain } from "@voltis/modules/Database/Schema/ColumnValueDomain";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";

/**
 * The judge of a value against a column's SQL type, run before any SQL.
 * The server would refuse a value outside the column's domain with an
 * error, and inside a transaction that error aborts the caller's whole
 * transaction — so every value the judge lets through must be one the
 * server reads without complaint, and every value it refuses must be
 * one no row could hold.
 *
 * `accepts()` is the value check `.unique()` and `.exists()` run before
 * they query. Its domains follow PostgreSQL's own input rules, tightened
 * where the driver would bend a value on its way out (a lone surrogate
 * becomes U+FFFD) and where the field checks a canonical form (an int8
 * read as a string is decimal digits only).
 *
 * `judgeKeyInput()` is the check a repository's finders run on a key:
 * every spelling the server reads is readable, with no canonical form,
 * so a key is never reported missing because of how it was written.
 * The live tier runs the same spellings past the server itself. A cell
 * that is not a string, a number, a bigint or a boolean is no key of an
 * integer, uuid or text column, whatever its string form: that is the
 * finders' own rule, which the server is not asked about.
 *
 * `storedFormOfKey()` is the one form the server stores a readable key
 * in and hands back, which a commit matches the keys an INSERT returns
 * by, so a key sent spelled another way meets the server's spelling.
 */

const INT8_MAXIMUM_TEXT = "9223372036854775807";
const INT8_MINIMUM_TEXT = "-9223372036854775808";

const CANONICAL_UUID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";

/**
 * Key cells that are not strings, numbers, bigints or booleans. Several
 * have a string form that an integer, uuid or text key reads —
 * `String(["1"])` is "1" — which the judge must never read in the
 * cell's place.
 */
const NON_SCALAR_CELLS: readonly unknown[] = [
    null,
    undefined,
    [],
    ["1"],
    [1],
    [CANONICAL_UUID],
    [["1"]],
    new Date(0),
    new Date(Number.NaN),
    new Uint8Array([0x31]),             // the byte of "1"
    new Uint8Array(16),                 // a uuid's binary size
    { id: 1 },
    { toString: function (): string { return "1"; } },
    Object.create(null),
    new Map([["id", 1]]),
    new Set(["1"]),
    new String("1"),
    new Number(1),
    Object(1n),
    Promise.resolve(1),
    Symbol("1"),
    function (): number { return 1; },
];

describe("ColumnValueDomain.accepts() — the value a database validation rule checks", () => {
    describe("text, varchar and citext — any well-formed string without NUL", () => {
        const textTypes: string[] = ["text", "varchar", "citext"];

        test.each(textTypes)("%s accepts the empty string, emoji, combining marks, separators and a very long string", (sqlType: string) => {
            const acceptedValues = [
                "",
                "plain",
                "\u{1F642}",            // an astral emoji: a well-formed surrogate PAIR
                "e\u0301",              // e + combining acute accent, stored as written
                "\uFEFF",               // a byte-order mark is an ordinary character
                "line\u2028separator",  // U+2028 is legal text, not a terminator here
                "x".repeat(1_000_000),
            ];

            for (const value of acceptedValues)
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "none")).toBe(true);
            }

            // The escapes are the characters they name.
            expect("e\u0301".codePointAt(1)).toBe(0x0301);
            expect("\uFEFF".codePointAt(0)).toBe(0xFEFF);
            expect("line\u2028separator".codePointAt(4)).toBe(0x2028);
        });

        test.each(textTypes)("%s refuses NUL anywhere in the string — the server cannot store it", (sqlType: string) => {
            expect("a\u0000b".charCodeAt(1)).toBe(0);

            expect(ColumnValueDomain.accepts("\u0000", sqlType, "none")).toBe(false);
            expect(ColumnValueDomain.accepts("a\u0000b", sqlType, "none")).toBe(false);
            expect(ColumnValueDomain.accepts("trailing\u0000", sqlType, "none")).toBe(false);
        });

        test.each(textTypes)("%s refuses lone surrogates — one has no UTF-8 form, so the server would silently be asked about another string, with U+FFFD in its place", (sqlType: string) => {
            const malformedValues = [
                "\uD800",           // a lone high surrogate
                "\uDFFF",           // a lone low surrogate
                "\uDC00\uD800",     // a pair in the wrong order
                "cut \uD83D",       // an emoji truncated mid-pair
            ];

            for (const value of malformedValues)
            {
                expect(value.isWellFormed()).toBe(false);
                expect(ColumnValueDomain.accepts(value, sqlType, "none")).toBe(false);
            }
        });

        test.each(textTypes)("%s refuses a value that is not a string", (sqlType: string) => {
            for (const value of [5, 5n, true, null, undefined, {}, ["a"]])
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "none")).toBe(false);
            }
        });
    });

    describe("uuid — PostgreSQL's uuid input grammar", () => {
        test("accepts every spelling the server accepts: case, braces, and a hyphen after any group of four digits", () => {
            const acceptedValues = [
                CANONICAL_UUID,
                CANONICAL_UUID.toUpperCase(),
                `{${CANONICAL_UUID}}`,
                "a0eebc999c0b4ef8bb6d6bb9bd380a11",
                "a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11",
                "{a0eebc999c0b4ef8bb6d6bb9bd380a11}",
                "A0eEbC99-9c0B-4Ef8-bB6d-6bB9bD380a11",
            ];

            for (const value of acceptedValues)
            {
                expect(ColumnValueDomain.accepts(value, "uuid", "none")).toBe(true);
            }
        });

        test("refuses the wrong digit count, non-hex digits, and hyphens anywhere but between groups of four", () => {
            const refusedValues = [
                CANONICAL_UUID.slice(0, -1),                 // 31 digits
                `${CANONICAL_UUID}1`,                        // 33 digits
                `g${CANONICAL_UUID.slice(1)}`,               // a non-hex digit
                `-${CANONICAL_UUID}`,                        // a leading hyphen
                `${CANONICAL_UUID}-`,                        // a trailing hyphen
                "a0eebc99--9c0b-4ef8-bb6d-6bb9bd380a11",     // two hyphens in a row
                "a0e-ebc99-9c0b-4ef8-bb6d-6bb9bd380a11",     // a hyphen inside a group of four
                "",
            ];

            for (const value of refusedValues)
            {
                expect(ColumnValueDomain.accepts(value, "uuid", "none")).toBe(false);
            }
        });

        test("refuses unmatched braces and brackets the server does not know", () => {
            const refusedValues = [
                `{${CANONICAL_UUID}`,
                `${CANONICAL_UUID}}`,
                `[${CANONICAL_UUID}]`,
                `urn:uuid:${CANONICAL_UUID}`,
            ];

            for (const value of refusedValues)
            {
                expect(ColumnValueDomain.accepts(value, "uuid", "none")).toBe(false);
            }
        });

        test("refuses surrounding whitespace and a trailing newline — the whole value must match, not a line of it", () => {
            expect(ColumnValueDomain.accepts(` ${CANONICAL_UUID}`, "uuid", "none")).toBe(false);
            expect(ColumnValueDomain.accepts(`${CANONICAL_UUID} `, "uuid", "none")).toBe(false);
            expect(ColumnValueDomain.accepts(`${CANONICAL_UUID}\n`, "uuid", "none")).toBe(false);
        });

        test("refuses NUL and a value that is not a string", () => {
            expect(ColumnValueDomain.accepts(`${CANONICAL_UUID}\u0000`, "uuid", "none")).toBe(false);
            expect(ColumnValueDomain.accepts(12345, "uuid", "none")).toBe(false);
            expect(ColumnValueDomain.accepts(null, "uuid", "none")).toBe(false);
        });
    });

    describe("int2 — a safe integer from -32768 to 32767", () => {
        test("accepts both bounds, zero and negative zero", () => {
            for (const value of [-32_768, 32_767, 0, -0, 1, -1])
            {
                expect(ColumnValueDomain.accepts(value, "int2", "none")).toBe(true);
            }
        });

        test("refuses one past either bound, fractions, the non-finite numbers, and non-numbers", () => {
            for (const value of [-32_769, 32_768, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "5", 5n, null])
            {
                expect(ColumnValueDomain.accepts(value, "int2", "none")).toBe(false);
            }
        });
    });

    describe("int4 and serial — a safe integer from -2147483648 to 2147483647", () => {
        test.each(["int4", "serial"])("%s accepts both bounds", (sqlType: string) => {
            expect(ColumnValueDomain.accepts(-2_147_483_648, sqlType, "none")).toBe(true);
            expect(ColumnValueDomain.accepts(2_147_483_647, sqlType, "none")).toBe(true);
            expect(ColumnValueDomain.accepts(-0, sqlType, "none")).toBe(true);
        });

        test.each(["int4", "serial"])("%s refuses one past either bound, fractions and the non-finite numbers", (sqlType: string) => {
            for (const value of [-2_147_483_649, 2_147_483_648, 0.1 + 0.2, Number.NaN, Number.POSITIVE_INFINITY, "1"])
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "none")).toBe(false);
            }
        });
    });

    describe("int8 and bigserial read as numbers — a safe integer", () => {
        test.each(["int8", "bigserial"])("%s accepts the safe-integer bounds and negative ids", (sqlType: string) => {
            for (const value of [Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 0, -0, -42])
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "number")).toBe(true);
            }
        });

        test.each(["int8", "bigserial"])("%s refuses 2**53 and above — past it a number no longer names one integer", (sqlType: string) => {
            // 2**53 + 1 is not representable: it rounds to 2**53, so
            // both spellings name the same double, and neither is safe.
            expect(2 ** 53 + 1).toBe(2 ** 53);

            for (const value of [2 ** 53, 2 ** 53 + 1, -(2 ** 53), 1e21])
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "number")).toBe(false);
            }
        });

        test.each(["int8", "bigserial"])("%s refuses fractions, the non-finite numbers and non-numbers", (sqlType: string) => {
            for (const value of [1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "7", 7n, null])
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "number")).toBe(false);
            }
        });
    });

    describe("int8 and bigserial read as strings — decimal digits within the int8 range", () => {
        test.each(["int8", "bigserial"])("%s accepts the int8 bounds, leading zeros and negative zero", (sqlType: string) => {
            for (const value of ["0", "7", "-1", "007", "-0", INT8_MAXIMUM_TEXT, INT8_MINIMUM_TEXT])
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "none")).toBe(true);
            }
        });

        test.each(["int8", "bigserial"])("%s refuses one past either bound — compared as bigint, never rounded through a number", (sqlType: string) => {
            // Both neighbours round to the same double as the bound, so
            // a check through Number would let them through.
            expect(Number("9223372036854775808")).toBe(Number(INT8_MAXIMUM_TEXT));

            expect(ColumnValueDomain.accepts("9223372036854775808", sqlType, "none")).toBe(false);
            expect(ColumnValueDomain.accepts("-9223372036854775809", sqlType, "none")).toBe(false);
            expect(ColumnValueDomain.accepts("99999999999999999999999", sqlType, "none")).toBe(false);
        });

        test.each(["int8", "bigserial"])("%s refuses a million significant digits without parsing them — the digits are counted first", (sqlType: string) => {
            // BigInt()'s decimal parse is quadratic in the digit count: at
            // this length it throws a RangeError, and below that limit it
            // blocks the event loop for seconds. Handed to it, this value
            // fails the case with a throw or a timeout, never a slow pass.
            const millionDigits = "9".repeat(1_000_000);

            expect(ColumnValueDomain.accepts(millionDigits, sqlType, "none")).toBe(false);
            expect(ColumnValueDomain.accepts(`-${millionDigits}`, sqlType, "none")).toBe(false);
            // Twenty significant digits, the first count past int8's nineteen.
            expect(ColumnValueDomain.accepts("10000000000000000000", sqlType, "none")).toBe(false);
        });

        test.each(["int8", "bigserial"])("%s reads past a million leading zeros, as the server does — zeros never count towards int8's digits", (sqlType: string) => {
            const millionZeros = "0".repeat(1_000_000);

            expect(ColumnValueDomain.accepts(`${millionZeros}7`, sqlType, "none")).toBe(true);
            expect(ColumnValueDomain.accepts(millionZeros, sqlType, "none")).toBe(true);
            // The minimum's digits are one past the maximum's, so the sign
            // must survive the zeros being read past.
            expect(ColumnValueDomain.accepts(`-${millionZeros}9223372036854775808`, sqlType, "none")).toBe(true);
            expect(ColumnValueDomain.accepts(`${millionZeros}9223372036854775808`, sqlType, "none")).toBe(false);
        });

        test.each(["int8", "bigserial"])("%s refuses every non-canonical spelling, including forms the server itself would read", (sqlType: string) => {
            // The server accepts surrounding whitespace, a plus sign, a
            // `0x` prefix and digit-group underscores; the field takes
            // the canonical decimal form only.
            const refusedValues = [
                "",
                "-",
                "+1",
                " 1",
                "1 ",
                "1\n",
                "1e3",
                "0x10",
                "1_000",
                "1.0",
                "12abc",
                "\u0661\u0662\u0663",   // Arabic-Indic digits are not ASCII digits
            ];

            expect("\u0661".codePointAt(0)).toBe(0x0661);

            for (const value of refusedValues)
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "none")).toBe(false);
            }
        });

        test.each(["int8", "bigserial"])("%s refuses a number or a bigint — a string field hands over strings", (sqlType: string) => {
            expect(ColumnValueDomain.accepts(7, sqlType, "none")).toBe(false);
            expect(ColumnValueDomain.accepts(7n, sqlType, "none")).toBe(false);
        });
    });

    describe("int8 read as bigint — a bigint within the int8 range", () => {
        test("accepts the int8 bounds as bigints", () => {
            expect(ColumnValueDomain.accepts(0n, "int8", "bigint")).toBe(true);
            expect(ColumnValueDomain.accepts(BigInt(INT8_MAXIMUM_TEXT), "int8", "bigint")).toBe(true);
            expect(ColumnValueDomain.accepts(BigInt(INT8_MINIMUM_TEXT), "int8", "bigint")).toBe(true);
        });

        test("refuses one past either bound, and a number or string standing in for the bigint", () => {
            expect(ColumnValueDomain.accepts(BigInt(INT8_MAXIMUM_TEXT) + 1n, "int8", "bigint")).toBe(false);
            expect(ColumnValueDomain.accepts(BigInt(INT8_MINIMUM_TEXT) - 1n, "int8", "bigint")).toBe(false);
            expect(ColumnValueDomain.accepts(7, "int8", "bigint")).toBe(false);
            expect(ColumnValueDomain.accepts("7", "int8", "bigint")).toBe(false);
        });
    });

    describe("a SQL type the rules never check", () => {
        test.each(["numeric", "float8", "jsonb", "timestamptz", "bool", ""])("refuses every value for '%s' rather than guessing a domain", (sqlType: string) => {
            for (const value of ["1", 1, 1n, true])
            {
                expect(ColumnValueDomain.accepts(value, sqlType, "none")).toBe(false);
            }
        });
    });
});

describe("ColumnValueDomain.judgeKeyInput() — a finder's key cell, as the server reads it", () => {
    const integerTypes: string[] = ["int2", "int4", "serial", "int8", "bigserial"];
    const textTypes: string[] = ["text", "varchar", "citext"];

    describe("integer keys — PostgreSQL's integer input rules", () => {
        test.each(integerTypes)("%s reads every spelling the server reads, with no canonical form", (sqlType: string) => {
            const readableCells: unknown[] = [
                "1",
                "01",                   // leading zeros
                "+1",                   // a plus sign
                "-1",
                "-0",
                "0",
                " 1",                   // whitespace before
                "1 ",                   // and after
                "\t\n\v\f\r 7 \r\n",    // every character C's isspace() reads as whitespace
                "0x1F",                 // hexadecimal, either case
                "0X1f",
                "0o17",                 // octal
                "0b101",                // binary
                "1_000",                // an underscore between digits
                "0x_1F",                // after a prefix, an underscore may come first
                "-0x10",
                1,
                -0,                     // String(-0) is "0"
                7n,
            ];

            expect("\v".charCodeAt(0)).toBe(0x0B);
            expect("\f".charCodeAt(0)).toBe(0x0C);

            for (const cell of readableCells)
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, sqlType)).toBe("readable");
            }
        });

        test.each(integerTypes)("%s refuses what the server refuses: no digits, fractions, exponents, stray characters and misplaced underscores", (sqlType: string) => {
            const unreadableCells: unknown[] = [
                "",
                "   ",
                "-",
                "+",
                "+-1",
                "- 1",                  // whitespace between the sign and the digits
                "1 2",                  // whitespace between digits
                "1.0",
                "1.5",
                "1e3",
                "abc",
                "12abc",
                "_1",                   // an underscore before the first decimal digit
                "1_",                   // and one with no digit after it
                "1__0",
                "0x",                   // a prefix with no digits
                "0x1_",
                "0x__1",
                "0b2",
                "0o8",
                "0xg",
                "00x10",                // a prefix must open the number
                "١٢",                   // Arabic-Indic digits are not ASCII digits
                "1 ",                   // a no-break space is not whitespace to the server
                "1\u0000",              // NUL
                "\uD800",               // a lone surrogate
                1.5,
                Number.NaN,             // String() gives "NaN"
                Number.POSITIVE_INFINITY,
                1e21,                   // String() gives "1e+21"
                0.1 + 0.2,
                true,
                false,
            ];

            expect(" ".codePointAt(0)).toBe(0xA0);
            expect(String(1e21)).toBe("1e+21");

            for (const cell of unreadableCells)
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, sqlType)).toBe("unreadable");
            }
        });

        test("int2 reads its own range only: both bounds, but not one past either", () => {
            expect(ColumnValueDomain.judgeKeyInput("-32768", "int2")).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput(32_767, "int2")).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("0x7FFF", "int2")).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("32768", "int2")).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput(-32_769, "int2")).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput("0x8000", "int2")).toBe("unreadable");
        });

        test.each(["int4", "serial"])("%s reads its own range only, and a number past 2^53 overflows it", (sqlType: string) => {
            expect(ColumnValueDomain.judgeKeyInput("-2147483648", sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("2147483647", sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("-0x80000000", sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("2147483648", sqlType)).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput("0x80000000", sqlType)).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput(2 ** 53, sqlType)).toBe("unreadable");
        });

        test.each(["int8", "bigserial"])("%s reads its own range only, in every base, compared as bigints", (sqlType: string) => {
            const twoToThe63InBinary = `0b1${"0".repeat(63)}`;

            expect(ColumnValueDomain.judgeKeyInput("9223372036854775807", sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("-9223372036854775808", sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput(9_223_372_036_854_775_807n, sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("-0x8000000000000000", sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput(`-${twoToThe63InBinary}`, sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("-0o1000000000000000000000", sqlType)).toBe("readable");
            // 2^53 has lost no precision as a number, and the server reads its text.
            expect(ColumnValueDomain.judgeKeyInput(2 ** 53, sqlType)).toBe("readable");

            expect(ColumnValueDomain.judgeKeyInput("9223372036854775808", sqlType)).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput("-9223372036854775809", sqlType)).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput(9_223_372_036_854_775_808n, sqlType)).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput("0x8000000000000000", sqlType)).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput(twoToThe63InBinary, sqlType)).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput("0o1000000000000000000000", sqlType)).toBe("unreadable");
        });

        test.each(integerTypes)("%s reads past a million leading zeros and refuses a million digits, in one pass each", (sqlType: string) => {
            const millionZeros = "0".repeat(1_000_000);

            expect(ColumnValueDomain.judgeKeyInput(`${millionZeros}7`, sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput(`0x${millionZeros}7`, sqlType)).toBe("readable");
            expect(ColumnValueDomain.judgeKeyInput("9".repeat(1_000_000), sqlType)).toBe("unreadable");
            expect(ColumnValueDomain.judgeKeyInput(`${"1_".repeat(500_000)}1`, sqlType)).toBe("unreadable");
        });
    });

    describe("uuid keys — the uuid_in grammar", () => {
        test("reads every spelling the server reads: case, braces, and hyphens after any group of four", () => {
            for (const cell of [CANONICAL_UUID, CANONICAL_UUID.toUpperCase(), `{${CANONICAL_UUID}}`, "a0eebc999c0b4ef8bb6d6bb9bd380a11", "a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11"])
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, "uuid")).toBe("readable");
            }
        });

        test("refuses anything else: a number, a boolean, surrounding whitespace, unmatched braces, NUL and a lone surrogate", () => {
            for (const cell of [5, 5n, true, "", ` ${CANONICAL_UUID}`, `{${CANONICAL_UUID}`, CANONICAL_UUID.slice(0, -1), `${CANONICAL_UUID}\u0000`, `${CANONICAL_UUID.slice(0, -1)}\uD800`, "not-a-uuid"])
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, "uuid")).toBe("unreadable");
            }
        });
    });

    describe("text keys — matched as written, refused only for what no text column can store", () => {
        test.each(textTypes)("%s reads any string, number or boolean as the text the driver sends", (sqlType: string) => {
            for (const cell of ["", "01", " 1", "\u{1F642}", "é", "x".repeat(1_000_000), 5, -0, 5n, true])
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, sqlType)).toBe("readable");
            }
        });

        test.each(textTypes)("%s refuses NUL and a lone surrogate", (sqlType: string) => {
            for (const cell of ["a\u0000b", "\u0000", "\uD800", "cut \uD83D", "\uDC00\uD800"])
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, sqlType)).toBe("unreadable");
            }
        });
    });

    // Regression: a cell of any kind but a string, a number, a bigint or
    // a boolean was unjudged, so an array or a Date given to a finder was
    // bound as given and reached the server.
    describe("a cell that is not a string, a number, a bigint or a boolean is no key of an integer, uuid or text column", () => {
        test.each([...integerTypes, "uuid", ...textTypes])("%s finds every such cell unreadable, whatever its string form", (sqlType: string) => {
            // The string forms the judge must never read in the cells' place.
            expect(String(["1"])).toBe("1");
            expect(String([CANONICAL_UUID])).toBe(CANONICAL_UUID);
            expect(String(new Number(1))).toBe("1");

            for (const cell of NON_SCALAR_CELLS)
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, sqlType)).toBe("unreadable");
            }
        });
    });

    describe("what the judge does not model is unjudged, so the server decides", () => {
        test.each(["numeric", "timestamptz", "bytea", "bool", "bpchar", "jsonb", ""])("a key column of type '%s'", (sqlType: string) => {
            for (const cell of ["1", "abc", 1, 1.5, 1n, true])
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, sqlType)).toBe("unjudged");
            }
        });

        test.each(["timestamptz", "date", "bytea", "numeric", "jsonb", ""])("a cell of any other kind for a key column of type '%s', the values that type takes among them", (sqlType: string) => {
            for (const cell of [...NON_SCALAR_CELLS, Instant.fromEpochMilliseconds(0), LocalDate.of(2026, 10, 28)])
            {
                expect(ColumnValueDomain.judgeKeyInput(cell, sqlType)).toBe("unjudged");
            }
        });
    });
});

describe("ColumnValueDomain.storedFormOfKey() — a readable key as the server stores it and hands it back", () => {
    test("a uuid in any spelling the server reads is its lowercase 8-4-4-4-12 form", () => {
        for (const cell of [
            CANONICAL_UUID,
            CANONICAL_UUID.toUpperCase(),
            `{${CANONICAL_UUID}}`,
            "a0eebc999c0b4ef8bb6d6bb9bd380a11",
            "a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11",
            "{A0EEBC999C0B4EF8BB6D6BB9BD380A11}",
        ])
        {
            expect(ColumnValueDomain.storedFormOfKey(cell, "uuid")).toBe(CANONICAL_UUID);
        }
    });

    test.each(["int2", "int4", "serial", "int8", "bigserial"])("an integer in any spelling %s reads is its plain decimal form", (sqlType: string) => {
        const storedFormsBySpelling: readonly (readonly [unknown, string])[] = [
            ["7", "7"],
            ["007", "7"],
            ["+7", "7"],
            [" 7 ", "7"],
            ["\t\n7\r\n", "7"],
            ["-007", "-7"],
            ["-0", "0"],
            ["0x1F", "31"],
            ["-0x10", "-16"],
            ["0o17", "15"],
            ["0b101", "5"],
            ["1_000", "1000"],
            [7, "7"],
            [7n, "7"],
        ];

        for (const [spelling, storedForm] of storedFormsBySpelling)
        {
            expect(ColumnValueDomain.storedFormOfKey(spelling, sqlType)).toBe(storedForm);
        }
    });

    test.each(["int8", "bigserial"])("%s keeps every digit of its extremes, past the numbers' safe range", (sqlType: string) => {
        expect(ColumnValueDomain.storedFormOfKey(INT8_MAXIMUM_TEXT, sqlType)).toBe(INT8_MAXIMUM_TEXT);
        expect(ColumnValueDomain.storedFormOfKey(INT8_MINIMUM_TEXT, sqlType)).toBe(INT8_MINIMUM_TEXT);
        expect(ColumnValueDomain.storedFormOfKey(`000${INT8_MAXIMUM_TEXT}`, sqlType)).toBe(INT8_MAXIMUM_TEXT);
        expect(ColumnValueDomain.storedFormOfKey(9_223_372_036_854_775_807n, sqlType)).toBe(INT8_MAXIMUM_TEXT);
    });

    test.each(["text", "varchar", "citext"])("a %s key is stored as written: case, padding and leading zeros all kept", (sqlType: string) => {
        for (const cell of [CANONICAL_UUID.toUpperCase(), " padded ", "007", "\u00C9mile", "\u{1F642}"])
        {
            expect(ColumnValueDomain.storedFormOfKey(cell, sqlType)).toBe(cell);
        }

        expect(ColumnValueDomain.storedFormOfKey(7, sqlType)).toBe("7");
    });

    test("a key the server would refuse has no stored form, since no row holds it", () => {
        expect(ColumnValueDomain.storedFormOfKey("not-a-uuid", "uuid")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey(` ${CANONICAL_UUID}`, "uuid")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey("abc", "int4")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey("32768", "int2")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey(1.5, "int8")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey("a\u0000b", "text")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey("\uD800", "citext")).toBeNull();
    });

    test("a type the judge does not model has no stored form either, so the key is compared as given", () => {
        expect(ColumnValueDomain.storedFormOfKey("1", "numeric")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey("\\x01", "bytea")).toBeNull();
    });

    test("a cell that is not a string, a number, a bigint or a boolean has no stored form either, whatever its string form", () => {
        expect(ColumnValueDomain.storedFormOfKey(new Date(0), "uuid")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey(new Uint8Array([1]), "int4")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey(null, "text")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey(["7"], "int4")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey([CANONICAL_UUID], "uuid")).toBeNull();
        expect(ColumnValueDomain.storedFormOfKey(new String("7"), "text")).toBeNull();
    });
});
