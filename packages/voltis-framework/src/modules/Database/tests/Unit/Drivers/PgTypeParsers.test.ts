import { describe, expect, test } from "bun:test";

import { PgTypeParsers } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgTypeParsers";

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

describe("PgTypeParsers", () => {
    describe("the pinned OID set — anti-vacuous both ways", () => {
        test("every pinned scalar OID actually has a parser", () => {
            // 16 boolean, 20 int8, 21 int2, 23 int4, 25 text,
            // 114 json, 700 float4, 701 float8, 1042 bpchar,
            // 1043 varchar, 1700 numeric, 2950 uuid, 3802 jsonb.
            const pinnedOids = [16, 20, 21, 23, 25, 114, 700, 701, 1042, 1043, 1700, 2950, 3802];

            for (const pinnedOid of pinnedOids)
            {
                expect(PgTypeParsers.pinnedTextParser(pinnedOid)).not.toBe(null);
            }
        });

        test.each([
            [1114, "timestamp"],
            [1184, "timestamptz"],
            [1082, "date"],
            [17, "bytea"],
            [1007, "int4[]"],
            [1016, "int8[]"],
            [999_999, "an unknown extension OID"],
        ])("OID %d (%s) is deliberately unpinned — the map returns null and pg's own registry takes over", (oid) => {
            // Temporal types, bytea and arrays delegate to pg's
            // battle-tested parsers; the null here IS the delegation
            // decision, not a gap.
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
});
