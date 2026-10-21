import { describe, expect, test } from "bun:test";

import {
    Duration,
    type IanaTimeZone,
    Instant,
    LocalDate,
    LocalDateTime,
    LocalTime,
    ZonedDateTime,
} from "@voltis/modules/DateTime/main";
import { StructuralEquality } from "@voltis/modules/Domain/Internal/StructuralEquality";

/**
 * The domain's one value-equality judge: value objects compare their
 * values with it, and the unit of work decides with it whether a
 * column changed. Every case asks both ways round, since equality that
 * depends on which side asks is no equality.
 */

const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;
const UTC: IanaTimeZone = "UTC" as IanaTimeZone;

/** Whether the judge finds the pair equal, failing loud when the two orders disagree. */
function equalEitherWay(left: unknown, right: unknown): boolean
{
    const forwards = StructuralEquality.equals(left, right);
    const backwards = StructuralEquality.equals(right, left);

    if (forwards !== backwards)
    {
        throw new Error(`the judge answered ${String(forwards)} one way round and ${String(backwards)} the other`);
    }

    return forwards;
}

/** A three-element array with no element at index 1: a hole, not an `undefined`. */
function arrayWithHoleInTheMiddle(): number[]
{
    const elements: number[] = [];

    elements[0] = 1;
    elements[2] = 3;

    return elements;
}

/** Compared by its own `equals()`. */
class Temperature
{
    public readonly celsius: number;

    public constructor(celsius: number)
    {
        this.celsius = celsius;
    }

    public equals(other: Temperature): boolean
    {
        return other.celsius === this.celsius;
    }
}

/** The same shape and method as `Temperature`, in another class. */
class Reading
{
    public readonly celsius: number;

    public constructor(celsius: number)
    {
        this.celsius = celsius;
    }

    public equals(other: Reading): boolean
    {
        return other.celsius === this.celsius;
    }
}

/** An `equals()` that answers a truthy value other than `true`. */
class LooseAnswer
{
    public equals(): number
    {
        return 1;
    }
}

/** An instance with no `equals()`, so equal only to itself. */
class Coordinates
{
    public readonly latitude: number;
    public readonly longitude: number;

    public constructor(latitude: number, longitude: number)
    {
        this.latitude = latitude;
        this.longitude = longitude;
    }
}

describe("primitives", () => {
    test.each([
        ["the same number", 7, 7, true],
        ["the same string", "Ada", "Ada", true],
        ["the same boolean", true, true, true],
        ["the same bigint", 7n, 7n, true],
        ["null and null", null, null, true],
        ["undefined and undefined", undefined, undefined, true],
        ["a number and its string", 7, "7", false],
        ["a bigint and its number", 7n, 7, false],
        ["null and undefined", null, undefined, false],
        ["zero and false", 0, false, false],
        ["an empty string and false", "", false, false],
    ])("%s: %p and %p compare by ===", (_description, left, right, expected) => {
        expect(equalEitherWay(left, right)).toBe(expected);
    });

    test("NaN equals NaN, so every value equals itself", () => {
        expect(equalEitherWay(Number.NaN, Number.NaN)).toBe(true);
        expect(equalEitherWay(Number.NaN, 0)).toBe(false);
    });

    test("0 and -0 are equal, as === makes them", () => {
        expect(equalEitherWay(0, -0)).toBe(true);
    });

    test("strings compare by code unit, so the two normal forms of one name differ", () => {
        expect(equalEitherWay("Ren\u00E9e", "Rene\u0301e")).toBe(false);
    });
});

describe("byte arrays, byte by byte", () => {
    test("two arrays holding the same bytes are equal, two empty ones included", () => {
        expect(equalEitherWay(new Uint8Array([1, 2, 255]), new Uint8Array([1, 2, 255]))).toBe(true);
        expect(equalEitherWay(new Uint8Array([]), new Uint8Array([]))).toBe(true);
    });

    test("a Buffer equals a Uint8Array holding the same bytes, as a bytea cell read back equals the bytes an app set", () => {
        expect(equalEitherWay(Buffer.from([1, 2, 255]), new Uint8Array([1, 2, 255]))).toBe(true);
    });

    test("one byte different, or one byte more, is a difference", () => {
        expect(equalEitherWay(new Uint8Array([1, 2, 255]), new Uint8Array([1, 2, 254]))).toBe(false);
        expect(equalEitherWay(new Uint8Array([1, 2]), new Uint8Array([1, 2, 0]))).toBe(false);
    });

    test("bytes never equal an array or an object listing the same numbers", () => {
        expect(equalEitherWay(new Uint8Array([1, 2]), [1, 2])).toBe(false);
        expect(equalEitherWay(new Uint8Array([1, 2]), { 0: 1, 1: 2 })).toBe(false);
    });
});

describe("arrays, element by element", () => {
    test("the same elements in the same order are equal; another order, or another length, is not", () => {
        expect(equalEitherWay([1, "two", null], [1, "two", null])).toBe(true);
        expect(equalEitherWay([1, 2], [2, 1])).toBe(false);
        expect(equalEitherWay([1, 2], [1, 2, 3])).toBe(false);
        expect(equalEitherWay([], [])).toBe(true);
    });

    test("arrays and objects nested in an array compare by content", () => {
        expect(equalEitherWay([[1, [2]], { tags: ["a"] }], [[1, [2]], { tags: ["a"] }])).toBe(true);
        expect(equalEitherWay([[1, [2]], { tags: ["a"] }], [[1, [3]], { tags: ["a"] }])).toBe(false);
    });

    test("two arrays with a hole in the same place are equal, and a hole is not the value another array holds there", () => {
        const withHole = arrayWithHoleInTheMiddle();

        expect(1 in withHole).toBe(false);
        expect(equalEitherWay(withHole, arrayWithHoleInTheMiddle())).toBe(true);
        expect(equalEitherWay(withHole, [1, 2, 3])).toBe(false);
    });

    test("a hole reads as undefined, as any element read does, so it equals an array holding undefined there", () => {
        // Unlike a plain object's missing key: JSON.stringify writes a
        // hole and an undefined element alike, as null, so a stored
        // document cannot tell the two apart either.
        expect(equalEitherWay(arrayWithHoleInTheMiddle(), [1, undefined, 3])).toBe(true);
    });

    test("an array never equals an object with the same indices", () => {
        expect(equalEitherWay(["a", "b"], { 0: "a", 1: "b", length: 2 })).toBe(false);
    });
});

describe("plain objects, by key set and recursion", () => {
    test("the same keys holding equal values are equal, whatever the key order", () => {
        expect(equalEitherWay({ name: "Ada", tags: ["admin"] }, { tags: ["admin"], name: "Ada" })).toBe(true);
        expect(equalEitherWay({}, {})).toBe(true);
    });

    test("a missing key is not a key holding undefined: the key sets differ", () => {
        expect(equalEitherWay({ name: "Ada" }, { name: "Ada", nickname: undefined })).toBe(false);
        expect(equalEitherWay({ nickname: undefined }, { middleName: undefined })).toBe(false);
    });

    test("another value under one key, or one key more, is a difference", () => {
        expect(equalEitherWay({ name: "Ada" }, { name: "Alan" })).toBe(false);
        expect(equalEitherWay({ name: "Ada" }, { name: "Ada", role: "admin" })).toBe(false);
    });

    test("an object with a null prototype is a plain object too, equal to a literal with the same keys", () => {
        const prototypeFree = Object.assign(Object.create(null) as Record<string, unknown>, { name: "Ada" });

        expect(equalEitherWay(prototypeFree, { name: "Ada" })).toBe(true);
        expect(equalEitherWay(prototypeFree, Object.assign(Object.create(null) as Record<string, unknown>, { name: "Ada" }))).toBe(true);
    });

    test("an own __proto__ key, as JSON.parse makes one, is compared as data and changes no prototype", () => {
        const planted = JSON.parse("{\"__proto__\": {\"polluted\": true}}") as Record<string, unknown>;

        expect(Object.hasOwn(planted, "__proto__")).toBe(true);
        expect(equalEitherWay(planted, JSON.parse("{\"__proto__\": {\"polluted\": true}}"))).toBe(true);
        expect(equalEitherWay(planted, JSON.parse("{\"__proto__\": {\"polluted\": false}}"))).toBe(false);
        expect(equalEitherWay(planted, {})).toBe(false);
        expect(Reflect.get({}, "polluted")).toBeUndefined();
    });

    test("an equals key holding data is compared as data, never called", () => {
        const document = JSON.parse("{\"equals\": true, \"version\": 1}") as unknown;

        expect(equalEitherWay(document, JSON.parse("{\"equals\": true, \"version\": 1}"))).toBe(true);
        expect(equalEitherWay(document, JSON.parse("{\"equals\": true, \"version\": 2}"))).toBe(false);
    });
});

describe("objects with an equals() method, by that method", () => {
    test("two instances of one class compare by its method", () => {
        expect(equalEitherWay(new Temperature(20), new Temperature(20))).toBe(true);
        expect(equalEitherWay(new Temperature(20), new Temperature(21))).toBe(false);
    });

    test("an instance of another class is never equal, though both methods would agree: the prototypes must match", () => {
        expect(equalEitherWay(new Temperature(20), new Reading(20))).toBe(false);
    });

    test("an instance never equals a plain object of its shape", () => {
        expect(equalEitherWay(new Temperature(20), { celsius: 20 })).toBe(false);
    });

    test("a method answering anything but true counts as unequal", () => {
        expect(equalEitherWay(new LooseAnswer(), new LooseAnswer())).toBe(false);
    });

    test.each([
        ["an instant", Instant.fromIso("2026-10-21T09:30:00.250Z"), Instant.fromIso("2026-10-21T09:30:00.250Z"), true],
        ["another instant", Instant.fromIso("2026-10-21T09:30:00.250Z"), Instant.fromIso("2026-10-21T09:30:00.251Z"), false],
        ["a local date", LocalDate.of(2026, 10, 21), LocalDate.of(2026, 10, 21), true],
        ["another local date", LocalDate.of(2026, 10, 21), LocalDate.of(2026, 10, 22), false],
        ["a local time", LocalTime.of(9, 30), LocalTime.of(9, 30), true],
        ["a local date and time", LocalDateTime.of(2026, 10, 21, 9, 30), LocalDateTime.of(2026, 10, 21, 9, 30), true],
        ["another local date and time", LocalDateTime.of(2026, 10, 21, 9, 30), LocalDateTime.of(2026, 10, 21, 9, 31), false],
        ["a duration of the same fields", Duration.of({ days: 7 }), Duration.of({ days: 7 }), true],
        ["a week against seven days, which a duration's own equality tells apart", Duration.of({ weeks: 1 }), Duration.of({ days: 7 }), false],
        [
            "one instant seen in two zones, which a zoned datetime's own equality calls equal",
            ZonedDateTime.of(2026, 10, 21, 10, 30, LONDON),
            ZonedDateTime.of(2026, 10, 21, 9, 30, UTC),
            true,
        ],
    ])("each datetime primitive by its own equals(): %s", (_description, left, right, expected) => {
        expect(equalEitherWay(left, right)).toBe(expected);
    });

    test("two different datetime primitives are never equal, though both have an equals()", () => {
        expect(equalEitherWay(LocalDate.of(1970, 1, 1), Instant.fromIso("1970-01-01T00:00:00.000Z"))).toBe(false);
    });
});

describe("everything else, equal only to itself", () => {
    test("a Date equals only itself, though another holds the same time", () => {
        const date = new Date(0);

        expect(equalEitherWay(date, date)).toBe(true);
        expect(equalEitherWay(date, new Date(0))).toBe(false);
    });

    test("a Map, a Set and an instance with no equals() each equal only themselves", () => {
        const map = new Map([["a", 1]]);
        const set = new Set([1]);
        const coordinates = new Coordinates(51.5, -0.1);

        expect([equalEitherWay(map, map), equalEitherWay(set, set), equalEitherWay(coordinates, coordinates)]).toEqual([true, true, true]);
        expect([
            equalEitherWay(map, new Map([["a", 1]])),
            equalEitherWay(set, new Set([1])),
            equalEitherWay(coordinates, new Coordinates(51.5, -0.1)),
        ]).toEqual([false, false, false]);
    });
});

describe("cycles", () => {
    test("two objects that each refer to themselves are equal, and the walk ends", () => {
        const left: Record<string, unknown> = { name: "loop" };
        const right: Record<string, unknown> = { name: "loop" };

        left["self"] = left;
        right["self"] = right;

        expect(equalEitherWay(left, right)).toBe(true);
    });

    test("a cycle through arrays ends the same way", () => {
        const left: unknown[] = [1];
        const right: unknown[] = [1];

        left.push(left);
        right.push(right);

        expect(equalEitherWay(left, right)).toBe(true);
    });

    test("cycles that differ in a value elsewhere are not equal", () => {
        const left: Record<string, unknown> = { name: "loop" };
        const right: Record<string, unknown> = { name: "other loop" };

        left["self"] = left;
        right["self"] = right;

        expect(equalEitherWay(left, right)).toBe(false);
    });

    test("a cycle against a finite chain of the same shape ends, and is a difference", () => {
        const cyclic: Record<string, unknown> = {};
        const finite = { next: { next: { next: {} } } };

        cyclic["next"] = cyclic;

        expect(equalEitherWay(cyclic, finite)).toBe(false);
    });

    test("an object met twice without a cycle is compared each time it is met", () => {
        const shared = { amount: 1 };

        expect(equalEitherWay({ first: shared, second: shared }, { first: { amount: 1 }, second: { amount: 2 } })).toBe(false);
        expect(equalEitherWay({ first: shared, second: shared }, { first: { amount: 1 }, second: { amount: 1 } })).toBe(true);
    });
});
