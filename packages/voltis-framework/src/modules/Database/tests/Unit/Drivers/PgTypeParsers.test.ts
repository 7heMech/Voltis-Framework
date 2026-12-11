import { describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { IsoPrecision } from "#voltis/modules/DateTime/Types/IsoPrecision";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import { DecodedServerText } from "#voltis/modules/Database/Drivers/DecodedServerText";
import { PgTypeParsers } from "#voltis/modules/Database/Drivers/Postgres/Internal/PgTypeParsers";
import { UnrepresentableTemporalValueError } from "#voltis/modules/Database/Errors/UnrepresentableTemporalValueError";

/**
 * Runs the pinned parser for an OID, failing loud when the OID is
 * unpinned — so a value assertion can never silently pass because
 * the map lost an entry.
 */
function parsePinned(oid: number, rawValue: string): unknown
{
    const parser = PgTypeParsers.pinnedTextParser(oid);

    if (parser === null)
    {
        throw new Error(`expected OID ${oid} to be pinned, but the map returned null`);
    }

    return parser(rawValue);
}

function captureParseFailure(oid: number, rawValue: string): unknown
{
    try
    {
        parsePinned(oid, rawValue);
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error(`expected OID ${oid} to reject '${rawValue}', but it parsed`);
}

function captureConversionFailure(arrayOid: number, delegatedValue: unknown): unknown
{
    try
    {
        PgTypeParsers.convertTemporalArrayValue(arrayOid, delegatedValue);
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error(`expected the OID ${arrayOid} conversion to reject, but it returned`);
}

describe("PgTypeParsers", () => {
    describe("the pinned OID set — anti-vacuous both ways", () => {
        test("every pinned scalar OID actually has a parser", () => {
            // 16 boolean, 20 int8, 21 int2, 23 int4, 25 text,
            // 114 json, 700 float4, 701 float8, 1042 bpchar,
            // 1043 varchar, 1082 date, 1083 time, 1114 timestamp,
            // 1184 timestamptz, 1700 numeric, 2950 uuid, 3802 jsonb.
            const pinnedOids = [
                16, 20, 21, 23, 25, 114, 700, 701, 1042, 1043, 1082, 1083, 1114, 1184, 1700, 2950, 3802,
            ];

            for (const pinnedOid of pinnedOids)
            {
                expect(PgTypeParsers.pinnedTextParser(pinnedOid)).not.toBe(null);
            }
        });

        test.each([
            [17, "bytea"],
            [1007, "int4[]"],
            [1016, "int8[]"],
            [1266, "timetz"],
            [999_999, "an unknown extension OID"],
        ])("OID %d (%s) is deliberately unpinned — the map returns null and pg's own registry takes over", (oid) => {
            // bytea and arrays delegate to pg's battle-tested parsers,
            // and timetz stays a raw string (a time-of-day with an
            // offset is a shape even Postgres's docs discourage); the
            // null here IS the delegation decision, not a gap.
            expect(PgTypeParsers.pinnedTextParser(oid)).toBe(null);
        });
    });

    describe("boolean (16) — the server's text form is exactly 't' or 'f'", () => {
        test("'t' is the ONLY true", () => {
            expect(parsePinned(16, "t")).toBe(true);
        });

        test("'f', and anything that merely looks truthy, is false — 'true', 'T', '1', ''", () => {
            expect(parsePinned(16, "f")).toBe(false);
            expect(parsePinned(16, "true")).toBe(false);
            expect(parsePinned(16, "T")).toBe(false);
            expect(parsePinned(16, "1")).toBe(false);
            expect(parsePinned(16, "")).toBe(false);
        });
    });

    describe("int8 (20) and numeric (1700) stay strings — precision is never silently lost", () => {
        test("an int8 beyond 2^53 survives byte-for-byte", () => {
            expect(parsePinned(20, "9007199254740993")).toBe("9007199254740993");
        });

        test("a numeric keeps every digit, trailing zeros included", () => {
            expect(parsePinned(1700, "123456789012345678901234567890.5"))
                .toBe("123456789012345678901234567890.5");
            expect(parsePinned(1700, "123.4500")).toBe("123.4500");
        });
    });

    describe("int2 (21) and int4 (23) are always exact numbers", () => {
        test("positive and negative values parse to numbers", () => {
            expect(parsePinned(21, "42")).toBe(42);
            expect(parsePinned(23, "-7")).toBe(-7);
            expect(parsePinned(23, "2147483647")).toBe(2_147_483_647);
        });
    });

    describe("float4 (700) and float8 (701) — IEEE 754 is the honest form", () => {
        test("ordinary values parse to numbers", () => {
            expect(parsePinned(700, "1.5")).toBe(1.5);
            expect(parsePinned(701, "-0.25")).toBe(-0.25);
        });

        test("the special values Postgres can send parse to their IEEE 754 selves", () => {
            expect(Number.isNaN(parsePinned(701, "NaN"))).toBe(true);
            expect(parsePinned(701, "Infinity")).toBe(Number.POSITIVE_INFINITY);
            expect(parsePinned(701, "-Infinity")).toBe(Number.NEGATIVE_INFINITY);
        });
    });

    describe("json (114) and jsonb (3802) parse to values", () => {
        test("objects, arrays, strings and null all come back parsed", () => {
            expect(parsePinned(3802, '{"a":1,"b":[true,null]}')).toEqual({ a: 1, b: [true, null] });
            expect(parsePinned(114, '"just a string"')).toBe("just a string");
            expect(parsePinned(3802, "null")).toBe(null);
        });

        test("invalid JSON throws the parse error — the server never sends it, so no repair layer exists", () => {
            expect(() => parsePinned(3802, "{oops")).toThrow(SyntaxError);
        });

        test("prototype-pollution vectors are STRIPPED on both OIDs — an own __proto__ key never leaves the parser", () => {
            // jsonb columns hold user-submitted documents by design, so
            // a planted vector reaches this parser deliberately. Strip
            // (not reject) keeps the stored row readable while leaving
            // nothing for a later userland merge to detonate.
            const jsonbDocument = parsePinned(
                3802,
                '{"__proto__": {"polluted": true}, "keep": 1, "nested": {"__proto__": {"x": 2}}}'
            ) as Record<string, unknown>;
            const jsonDocument = parsePinned(114, '{"__proto__": {"polluted": true}}') as Record<string, unknown>;

            expect(Object.hasOwn(jsonbDocument, "__proto__")).toBe(false);
            expect(Object.hasOwn(jsonbDocument["nested"] as object, "__proto__")).toBe(false);
            expect(jsonbDocument["keep"]).toBe(1);
            expect(Object.hasOwn(jsonDocument, "__proto__")).toBe(false);

            const merged = Object.assign({}, jsonbDocument);
            expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
        });

        test("the dangerous constructor shape is stripped, while an innocent constructor string survives", () => {
            const document = parsePinned(
                3802,
                '{"constructor": {"prototype": {"polluted": true}}, "meta": {"constructor": "CalendarEvent"}}'
            ) as Record<string, unknown>;

            expect(Object.hasOwn(document, "constructor")).toBe(false);
            expect((document["meta"] as Record<string, unknown>)["constructor"]).toBe("CalendarEvent");
        });
    });

    describe("the JSON-carrying array OIDs (199 json[], 3807 jsonb[])", () => {
        test("they are named for the adapter's sanitise wrap, and stay deliberately unpinned themselves", () => {
            // The adapter composes pg's own array parsing with
            // sanitiseParsedJson for exactly these OIDs — the set and
            // the wrap are one contract, so drift in either direction
            // fails here.
            expect([...PgTypeParsers.JSON_ARRAY_OIDS].sort()).toEqual([199, 3807]);
            expect(PgTypeParsers.pinnedTextParser(199)).toBe(null);
            expect(PgTypeParsers.pinnedTextParser(3807)).toBe(null);
        });

        test("sanitiseParsedJson strips vectors from already-parsed array elements in place", () => {
            const delegatedResult = JSON.parse(
                '[{"__proto__": {"polluted": true}, "keep": true}, {"constructor": {"prototype": {}}}]'
            ) as Record<string, unknown>[];

            const sanitised = PgTypeParsers.sanitiseParsedJson(delegatedResult) as Record<string, unknown>[];

            expect(sanitised).toBe(delegatedResult);
            expect(Object.hasOwn(sanitised[0], "__proto__")).toBe(false);
            expect(sanitised[0]["keep"]).toBe(true);
            expect(Object.hasOwn(sanitised[1], "constructor")).toBe(false);
        });
    });

    describe("text-family identity (25 text, 1043 varchar, 1042 bpchar, 2950 uuid)", () => {
        test("the raw string passes through by identity — the contract is explicit, not accidental", () => {
            const rawValue = "héllo 🙂 world";

            expect(parsePinned(25, rawValue)).toBe(rawValue);
            expect(parsePinned(1043, rawValue)).toBe(rawValue);
            expect(parsePinned(1042, rawValue)).toBe(rawValue);
            expect(parsePinned(2950, "a3f1c9e2-0000-4000-8000-000000000000"))
                .toBe("a3f1c9e2-0000-4000-8000-000000000000");
        });
    });

    describe("temporal columns — the framework's datetime primitives (1082 date, 1083 time, 1114 timestamp, 1184 timestamptz)", () => {
        // Regression: these OIDs once delegated to pg, whose parser
        // builds a `Date` at PROCESS-LOCAL midnight for a date column
        // (and interprets a zone-free timestamp in the local zone), so
        // a non-UTC deployment read calendar dates a day off. The
        // primitives carry each column's honest semantics with no
        // timezone in the reading at all.

        test("date (1082) → LocalDate — the calendar date, identical in every process timezone", () => {
            const parsed = parsePinned(1082, "2026-08-26");

            expect(parsed).toBeInstanceOf(LocalDate);
            expect((parsed as LocalDate).toIso()).toBe("2026-08-26");
        });

        test("time (1083) → LocalTime, with Postgres microseconds truncating to the primitives' millisecond resolution", () => {
            expect((parsePinned(1083, "13:45:00") as LocalTime).toIso({ precision: IsoPrecision.Milliseconds })).toBe("13:45:00.000");
            expect((parsePinned(1083, "13:45:00.123456") as LocalTime).toIso({ precision: IsoPrecision.Milliseconds })).toBe("13:45:00.123");
        });

        test("timestamp (1114) → LocalDateTime — the zone-free wall datetime, space separator normalised", () => {
            const parsed = parsePinned(1114, "2026-08-26 13:45:00.123456");

            expect(parsed).toBeInstanceOf(LocalDateTime);
            expect((parsed as LocalDateTime).toIso({ precision: IsoPrecision.Milliseconds })).toBe("2026-08-26T13:45:00.123");
        });

        test("timestamptz (1184) → Instant — bare-hour and minuted offsets both resolve to the same absolute time", () => {
            const utcForm = parsePinned(1184, "2026-08-26 13:45:00+00") as Instant;
            const indiaForm = parsePinned(1184, "2026-08-26 19:15:00+05:30") as Instant;
            const pacificForm = parsePinned(1184, "2026-08-26 05:45:00-08") as Instant;

            expect(utcForm).toBeInstanceOf(Instant);
            expect(utcForm.toIso({ precision: IsoPrecision.Milliseconds })).toBe("2026-08-26T13:45:00.000Z");
            expect(indiaForm.toIso({ precision: IsoPrecision.Milliseconds })).toBe("2026-08-26T13:45:00.000Z");
            expect(pacificForm.toIso({ precision: IsoPrecision.Milliseconds })).toBe("2026-08-26T13:45:00.000Z");
        });

        test("infinity, -infinity and BC values fail LOUD with UnrepresentableTemporalValueError naming type and value", () => {
            const infinityFailure = captureParseFailure(1082, "infinity");
            const negativeInfinityFailure = captureParseFailure(1184, "-infinity");
            const bcFailure = captureParseFailure(1114, "0043-01-01 00:00:00 BC");

            expect(infinityFailure).toBeInstanceOf(UnrepresentableTemporalValueError);
            expect((infinityFailure as UnrepresentableTemporalValueError).postgresTypeName).toBe("date");
            expect((infinityFailure as UnrepresentableTemporalValueError).message).toContain("'infinity'");
            expect(negativeInfinityFailure).toBeInstanceOf(UnrepresentableTemporalValueError);
            expect(bcFailure).toBeInstanceOf(UnrepresentableTemporalValueError);
            expect((bcFailure as UnrepresentableTemporalValueError).message).toContain("0043-01-01 00:00:00 BC");
        });

        test("Postgres's legal 24:00:00 time sits outside LocalTime's domain and fails loud rather than wrapping", () => {
            const failure = captureParseFailure(1083, "24:00:00");

            expect(failure).toBeInstanceOf(UnrepresentableTemporalValueError);
            expect((failure as UnrepresentableTemporalValueError).postgresTypeName).toBe("time");
        });
    });

    describe("temporal arrays — delegated elements mapped onto the same primitives", () => {
        test("the temporal-array OID set names date[], time[], timestamp[] and timestamptz[] — all unpinned themselves", () => {
            expect([...PgTypeParsers.TEMPORAL_ARRAY_OIDS].sort((a, b) => a - b)).toEqual([1115, 1182, 1183, 1185]);

            for (const arrayOid of PgTypeParsers.TEMPORAL_ARRAY_OIDS)
            {
                expect(PgTypeParsers.pinnedTextParser(arrayOid)).toBe(null);
            }
        });

        test("date[] elements — pg's local-midnight Dates — recover their calendar dates losslessly, nulls preserved", () => {
            // The local component reads are the exact inverse of pg's
            // `new Date(year, month - 1, day)` construction, so the
            // conversion holds in every process timezone.
            const converted = PgTypeParsers.convertTemporalArrayValue(
                1182,
                [new Date(2026, 7, 26), null, new Date(2024, 1, 29)]
            ) as readonly (LocalDate | null)[];

            expect(converted[0]?.toIso()).toBe("2026-08-26");
            expect(converted[1]).toBe(null);
            expect(converted[2]?.toIso()).toBe("2024-02-29");
        });

        test("timestamptz[] elements become Instants; timestamp[] elements recover their wall datetimes via local components", () => {
            const instantElements = PgTypeParsers.convertTemporalArrayValue(
                1185,
                [new Date(Date.UTC(2026, 7, 26, 13, 45, 0, 123))]
            ) as readonly Instant[];
            const wallElements = PgTypeParsers.convertTemporalArrayValue(
                1115,
                [new Date(2026, 7, 26, 13, 45, 0, 123)]
            ) as readonly LocalDateTime[];

            expect(instantElements[0].toIso({ precision: IsoPrecision.Milliseconds })).toBe("2026-08-26T13:45:00.123Z");
            expect(wallElements[0].toIso({ precision: IsoPrecision.Milliseconds })).toBe("2026-08-26T13:45:00.123");
        });

        test("time[] elements are delegated strings and share the scalar parser — including its failure shape", () => {
            const converted = PgTypeParsers.convertTemporalArrayValue(1183, ["13:45:00.123456", null]) as readonly (LocalTime | null)[];

            expect(converted[0]?.toIso({ precision: IsoPrecision.Milliseconds })).toBe("13:45:00.123");
            expect(converted[1]).toBe(null);

            expect(captureConversionFailure(1183, [new Date()])).toBeInstanceOf(UnrepresentableTemporalValueError);
        });

        test("multi-dimensional arrays recurse — nested sub-arrays convert element by element", () => {
            const converted = PgTypeParsers.convertTemporalArrayValue(
                1182,
                [[new Date(2026, 7, 26)], [new Date(2026, 7, 27)]]
            ) as readonly (readonly LocalDate[])[];

            expect(converted[0][0].toIso()).toBe("2026-08-26");
            expect(converted[1][0].toIso()).toBe("2026-08-27");
        });

        test("the infinity specials arrive as ±Infinity numbers and fail loud, exactly like their scalar forms", () => {
            const failure = captureConversionFailure(1182, [Number.POSITIVE_INFINITY]);

            expect(failure).toBeInstanceOf(UnrepresentableTemporalValueError);
            expect((failure as UnrepresentableTemporalValueError).postgresTypeName).toBe("date[]");
        });

        test("a BC element — a negative-year Date — is refused, so arrays reject exactly what the scalar parsers reject", () => {
            const bcDate = new Date(0);
            bcDate.setFullYear(-42, 0, 1);

            const failure = captureConversionFailure(1185, [bcDate]);

            expect(failure).toBeInstanceOf(UnrepresentableTemporalValueError);
            expect((failure as UnrepresentableTemporalValueError).postgresTypeName).toBe("timestamptz[]");
        });
    });

    describe("values decoded short of what the server stores keep the server's text", () => {
        // The documents a strip leaves equal are two jsonb values, and
        // can be two rows' keys.
        test.each([
            ["an own __proto__ key on jsonb (3802)", 3802, '{"scope": "safe", "__proto__": {"role": "admin"}}'],
            ["a constructor key whose value owns prototype, on jsonb (3802)", 3802, '{"scope": "safe", "constructor": {"prototype": {}}}'],
            ["a stripped key inside a nested document", 3802, '{"scope": {"__proto__": {"role": "admin"}}}'],
            ["a stripped key inside a top-level JSON array", 3802, '[{"__proto__": {"role": "admin"}}]'],
            ["an own __proto__ key on json (114)", 114, '{"scope": "safe", "__proto__": {"role": "admin"}}'],
        ])("%s records the text beside the stripped value", (_reason, oid, serverText) => {
            const parsed = parsePinned(oid, serverText);

            expect(Object.hasOwn(JSON.parse(JSON.stringify(parsed)) as object, "__proto__")).toBe(false);
            expect(DecodedServerText.serverTextOf(parsed)).toBe(serverText);
        });

        test.each([
            ["a number past a double's precision", '{"n": 12345678901234567890}'],
            // jsonb writes a number out in full, never with an exponent.
            ["a number past a double's range, as jsonb writes it", `{"n": 1${"0".repeat(400)}}`],
        ])("%s on jsonb (3802) records the text beside the decoded document", (_reason, serverText) => {
            expect(DecodedServerText.serverTextOf(parsePinned(3802, serverText))).toBe(serverText);
        });

        test.each([
            ["a document with no key to strip", '{"scope": "safe"}'],
            ["a long number a JavaScript number holds", '{"n": 12345678901234567000}'],
            ["a long number inside a string", '{"code": "12345678901234567890"}'],
            ["an innocent constructor key", '{"scope": "safe", "constructor": "Account"}'],
            ["the names inside string values, not as keys", '{"note": "__proto__ and constructor are words here"}'],
            ["a standalone prototype key", '{"prototype": {"role": "admin"}}'],
        ])("%s records nothing", (_reason, serverText) => {
            expect(DecodedServerText.serverTextOf(parsePinned(3802, serverText))).toBe(null);
        });

        test("a delegated JSON array parse records the array's text when an element was stripped, and nothing otherwise", () => {
            const delegatedParse = (rawValue: string): unknown => (JSON.parse(rawValue) as string[]).map((element) => JSON.parse(element) as unknown);
            const strippedText = JSON.stringify(['{"__proto__": {"role": "admin"}}', '{"scope": "safe"}']);
            const innocentText = JSON.stringify(['{"constructor": "Account"}']);

            const elementTexts = (rawValue: string): unknown => JSON.parse(rawValue) as unknown;
            const stripped = PgTypeParsers.sanitiseDelegatedJsonArray(strippedText, delegatedParse, elementTexts);
            const innocent = PgTypeParsers.sanitiseDelegatedJsonArray(innocentText, delegatedParse, elementTexts);

            const inexactText = JSON.stringify(['{"n": 12345678901234567890}']);
            const exactText = JSON.stringify(['{"n": 12345678901234567000}']);

            expect(DecodedServerText.serverTextOf(PgTypeParsers.sanitiseDelegatedJsonArray(inexactText, delegatedParse, elementTexts))).toBe(inexactText);
            expect(DecodedServerText.serverTextOf(PgTypeParsers.sanitiseDelegatedJsonArray(exactText, delegatedParse, elementTexts))).toBe(null);
            expect(stripped).toEqual([{}, { scope: "safe" }]);
            expect(DecodedServerText.serverTextOf(stripped)).toBe(strippedText);
            expect(DecodedServerText.serverTextOf(innocent)).toBe(null);
        });

        test.each([
            ["a lower bound of 0", "[0:0]={owner}", true],
            ["a negative lower bound", "[-2:-1]={a,b}", true],
            ["one bound per dimension", "[0:0][1:2]={{a,b}}", true],
            ["a second dimension's bound alone", "[1:1][3:4]={{a,b}}", true],
            ["an array with the default bounds", "{owner}", false],
            ["a JSON array, which starts with a bracket but names no dimensions", "[1,2]", false],
            ["a geometric value that starts with a bracket", "[(1,2),(3,4)]", false],
            ["a bound with no equals sign after it", "[0:0]", false],
            ["a dimension written with spaces", "[0 : 0]={owner}", false],
        ])("%s: explicit array bounds is %p", (_reason, serverText, hasBounds) => {
            expect(PgTypeParsers.hasExplicitArrayBounds(serverText)).toBe(hasBounds);
        });
    });
});

