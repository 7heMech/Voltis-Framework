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
import { ValueObject } from "@voltis/modules/Domain/ValueObject";

/**
 * The domain's value-equality judge, through its two entry points:
 * value objects compare their values with `equals()`, and the unit of
 * work decides with `equalsComparingDatesByTime()` whether a column
 * changed since its snapshot, which holds a copy of each date. Every
 * case asks both ways round, since equality that depends on which side
 * asks is no equality.
 */

const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;
const UTC: IanaTimeZone = "UTC" as IanaTimeZone;

/** Whether the judge finds the pair equal, failing loud when the two orders disagree. */
function equalEitherWay(left: unknown, right: unknown, judge: (left: unknown, right: unknown) => boolean = StructuralEquality.equals): boolean
{
    const forwards = judge(left, right);
    const backwards = judge(right, left);

    if (forwards !== backwards)
    {
        throw new Error(`the judge answered ${String(forwards)} one way round and ${String(backwards)} the other`);
    }

    return forwards;
}

/**
 * `holder` given one more own key, defined non-enumerable: a hidden key,
 * which `Object.keys()` and `JSON.stringify()` both skip.
 */
function withHiddenKey<HolderType extends object>(holder: HolderType, hiddenKey: PropertyKey, hiddenValue: unknown): HolderType
{
    Object.defineProperty(holder, hiddenKey, { value: hiddenValue, enumerable: false, writable: true, configurable: true });

    return holder;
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

/**
 * An `equals()` each instance holds as a field of its own, so every
 * instance holds a different function.
 */
class Badge
{
    public readonly code: string;

    public readonly equals = (other: Badge): boolean => other.code === this.code;

    public constructor(code: string)
    {
        this.code = code;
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

/** A `Date` of a class of the application's own. */
class Deadline extends Date
{
}

/** A `Date` whose own `equals()` calls two times on one UTC day the same. */
class CalendarDay extends Date
{
    public equals(other: CalendarDay): boolean
    {
        return other.toISOString().slice(0, 10) === this.toISOString().slice(0, 10);
    }
}

/** A `Date` whose `getTime()` answers the epoch, whatever time it holds. */
class EpochReportingDate extends Date
{
    public override getTime(): number
    {
        return 0;
    }
}

/** A value object holding a date: compared by its own `equals()`, which asks `StructuralEquality.equals()`. */
class DueBy extends ValueObject<{ due: Date }>
{
    public static create(due: Date): DueBy
    {
        return new DueBy({ due: due });
    }
}

/** The judge for a comparison with a copy: every rule of `equals()`, but a `Date` by the time it holds. */
function comparingDatesByTime(left: unknown, right: unknown): boolean
{
    return StructuralEquality.equalsComparingDatesByTime(left, right);
}

/** A document holding one date nested in an object and one in an array inside it, the second at the time given. */
function scheduleRemindingAt(remindAtTime: number): Record<string, unknown>
{
    return { window: { start: new Date(0), remindAt: [new Date(remindAtTime)] } };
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

describe("plain objects' key sets: both sides' visible keys, compared before any value", () => {
    test("a hidden key never stands in for a visible one: { a: 1 } and { b: 2 } hiding a: 1 differ, whichever side asks", () => {
        // Regression: the key check counted both sides' visible keys, then
        // asked only whether the right side owned each of the left's,
        // hidden or not, so this pair compared equal one way round and
        // unequal the other.
        const hidingA = withHiddenKey({ b: 2 }, "a", 1);

        expect([StructuralEquality.equals({ a: 1 }, hidingA), StructuralEquality.equals(hidingA, { a: 1 })]).toEqual([false, false]);
    });

    test("two objects each hiding the key the other shows differ, though each owns every key the other shows", () => {
        // Regression: owning the other side's keys passed the key check
        // both ways round, so this pair compared equal whichever side asked.
        expect(equalEitherWay(withHiddenKey({ a: 1 }, "b", 2), withHiddenKey({ b: 2 }, "a", 1))).toBe(false);
    });

    test("a key one side shows and the other hides is a difference, as JSON would write it for one side only", () => {
        expect(equalEitherWay({ a: 1, b: 2 }, withHiddenKey({ a: 1 }, "b", 2))).toBe(false);
    });

    test("a hidden key is compared on neither side, so visible keys holding equal values are equal, whatever each side hides", () => {
        expect(equalEitherWay({ a: 1 }, withHiddenKey({ a: 1 }, "b", 2))).toBe(true);
        expect(equalEitherWay(withHiddenKey({ a: 1 }, "b", 2), withHiddenKey({ a: 1 }, "b", 3))).toBe(true);
    });

    test("the visible key sets decide at every depth, and for an object with a null prototype too", () => {
        const prototypeFreeHidingA = withHiddenKey(Object.assign(Object.create(null) as Record<string, unknown>, { b: 2 }), "a", 1);

        expect(equalEitherWay({ inner: { a: 1 } }, { inner: withHiddenKey({ b: 2 }, "a", 1) })).toBe(false);
        expect(equalEitherWay({ a: 1 }, prototypeFreeHidingA)).toBe(false);
    });

    test("a symbol key is compared on neither side, whether it is visible or hidden", () => {
        const tag = Symbol("tag");

        expect(equalEitherWay({ a: 1, [tag]: "first" }, { a: 1 })).toBe(true);
        expect(equalEitherWay({ a: 1, [tag]: "first" }, { a: 1, [tag]: "second" })).toBe(true);
        expect(equalEitherWay(withHiddenKey({ a: 1 }, tag, "first"), { a: 1, [tag]: "second" })).toBe(true);
    });

    test("the key sets are compared before any value, so nothing is read off either side when they differ, not even a hidden equals", () => {
        let valueReads = 0;
        const countingReads = Object.defineProperties({ b: 3 } as Record<string, unknown>, {
            a: {
                get: function()
                {
                    valueReads += 1;

                    return 1;
                },
                enumerable: true,
                configurable: true,
            },
            equals: {
                get: function()
                {
                    valueReads += 1;

                    return undefined;
                },
                enumerable: false,
                configurable: true,
            },
        });

        expect(equalEitherWay({ a: 1, c: 3 }, countingReads)).toBe(false);
        expect(valueReads).toBe(0);
    });

    test("a key matches only the other side's own key of exactly that name: never one it inherits, nor another normal form of it", () => {
        // Reading __proto__ or constructor on an object that lacks the key
        // finds Object.prototype's member, so only an own-key match is one.
        expect(equalEitherWay(JSON.parse("{\"__proto__\": {}}"), { other: 1 })).toBe(false);
        expect(equalEitherWay({ constructor: Object }, { other: 1 })).toBe(false);
        expect(equalEitherWay({ "Ren\u00E9e": 1 }, { "Rene\u0301e": 1 })).toBe(false);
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

describe("an equals() method decides only between objects that both carry one, never between plain objects", () => {
    test("a plain object's hidden equals function is never called, so it equals one without it, whichever side asks", () => {
        // Regression: the method was looked up on the left side only, and
        // on a plain object too, so each of these pairs compared equal one
        // way round and unequal the other.
        let calls = 0;
        const refusingEquals = function(): boolean
        {
            calls += 1;

            return false;
        };
        const prototypeFreeHidingEquals = withHiddenKey(Object.assign(Object.create(null) as Record<string, unknown>, { a: 1 }), "equals", refusingEquals);

        expect(equalEitherWay({ a: 1 }, withHiddenKey({ a: 1 }, "equals", refusingEquals))).toBe(true);
        expect(equalEitherWay({ inner: { a: 1 } }, { inner: withHiddenKey({ a: 1 }, "equals", refusingEquals) })).toBe(true);
        expect(equalEitherWay(prototypeFreeHidingEquals, { a: 1 })).toBe(true);
        expect(calls).toBe(0);
    });

    test("a hidden equals never stands in for a visible key: { a: 1 } and { b: 2 } hiding a: 1 and an equals comparing a differ, whichever side asks", () => {
        const hidingAAndEquals = withHiddenKey(withHiddenKey({ b: 2 }, "a", 1), "equals", function(this: Record<string, unknown>, other: Record<string, unknown>): boolean
        {
            return other["a"] === this["a"];
        });

        expect([StructuralEquality.equals({ a: 1 }, hidingAAndEquals), StructuralEquality.equals(hidingAAndEquals, { a: 1 })]).toEqual([false, false]);
    });

    test("two plain objects hiding different equals functions are equal when their visible keys are, whichever side asks", () => {
        expect(equalEitherWay(withHiddenKey({ a: 1 }, "equals", () => true), withHiddenKey({ a: 1 }, "equals", () => false))).toBe(true);
    });

    test("a visible equals function on a plain object is data: equal only to the same function, and never called", () => {
        let calls = 0;
        const countingEquals = function(): boolean
        {
            calls += 1;

            return true;
        };

        expect(equalEitherWay({ a: 1, equals: countingEquals }, { a: 1, equals: countingEquals })).toBe(true);
        expect(equalEitherWay({ a: 1, equals: countingEquals }, { a: 1, equals: function(): boolean { return true; } })).toBe(false);
        expect(equalEitherWay({ a: 1, equals: countingEquals }, { a: 1 })).toBe(false);
        expect(calls).toBe(0);
    });

    test("an instance holding an own equals its class lacks never equals an instance without one, whichever side asks", () => {
        expect(equalEitherWay(withHiddenKey(new Coordinates(51.5, -0.1), "equals", () => true), new Coordinates(51.5, -0.1))).toBe(false);
    });

    test("an equals() each instance holds as a field of its own decides, though every instance holds a different function", () => {
        expect(equalEitherWay(new Badge("gold"), new Badge("gold"))).toBe(true);
        expect(equalEitherWay(new Badge("gold"), new Badge("silver"))).toBe(false);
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

    test("equals() compares a Date by identity wherever it sits, inside a plain object or an array too", () => {
        const date = new Date(0);

        expect([equalEitherWay({ at: date }, { at: date }), equalEitherWay([date], [date])]).toEqual([true, true]);
        expect([equalEitherWay({ at: date }, { at: new Date(0) }), equalEitherWay([date], [new Date(0)])]).toEqual([false, false]);
    });
});

describe("equalsComparingDatesByTime(): every rule of equals(), but a Date by the time it holds", () => {
    // The judge for a comparison with a copy, where identity cannot hold:
    // a copy of a date is never the date itself.
    test("two Dates holding the same time are equal, and a millisecond apart they are not", () => {
        expect(equalEitherWay(new Date(1_000), new Date(1_000), comparingDatesByTime)).toBe(true);
        expect(equalEitherWay(new Date(1_000), new Date(1_001), comparingDatesByTime)).toBe(false);
    });

    test("a Date compares by its time inside a plain object, inside an array, and nested deeper", () => {
        expect(equalEitherWay({ at: new Date(0) }, { at: new Date(0) }, comparingDatesByTime)).toBe(true);
        expect(equalEitherWay([new Date(0)], [new Date(0)], comparingDatesByTime)).toBe(true);
        expect(equalEitherWay(scheduleRemindingAt(5), scheduleRemindingAt(5), comparingDatesByTime)).toBe(true);
        expect(equalEitherWay(scheduleRemindingAt(5), scheduleRemindingAt(6), comparingDatesByTime)).toBe(false);
    });

    test("a Date never equals one of another class holding the same time, while two of one subclass compare by their time", () => {
        expect(equalEitherWay(new Date(0), new Deadline(0), comparingDatesByTime)).toBe(false);
        expect(equalEitherWay(new Deadline(0), new Deadline(0), comparingDatesByTime)).toBe(true);
        expect(equalEitherWay(new Deadline(0), new Deadline(1), comparingDatesByTime)).toBe(false);
    });

    test("two invalid Dates are equal, as NaN equals NaN, and an invalid Date never equals a valid one", () => {
        expect(equalEitherWay(new Date(Number.NaN), new Date(Number.NaN), comparingDatesByTime)).toBe(true);
        expect(equalEitherWay(new Date(Number.NaN), new Date(0), comparingDatesByTime)).toBe(false);
    });

    test("the earliest and the latest time a Date can hold compare like any other", () => {
        expect(equalEitherWay(new Date(-8.64e15), new Date(-8.64e15), comparingDatesByTime)).toBe(true);
        expect(equalEitherWay(new Date(8.64e15), new Date(8.64e15), comparingDatesByTime)).toBe(true);
        expect(equalEitherWay(new Date(-8.64e15), new Date(8.64e15), comparingDatesByTime)).toBe(false);
    });

    test("a Date never equals its time as a number, the ISO text JSON writes it as, an Instant of its time, or an empty object", () => {
        const date = new Date(0);

        expect([
            equalEitherWay(date, 0, comparingDatesByTime),
            equalEitherWay(date, "1970-01-01T00:00:00.000Z", comparingDatesByTime),
            equalEitherWay(date, Instant.fromEpochMilliseconds(0), comparingDatesByTime),
            equalEitherWay(date, {}, comparingDatesByTime),
        ]).toEqual([false, false, false, false]);
    });

    test("a Date of a class with an equals() of its own compares by its time, which a copy of it carries, where equals() asks the class", () => {
        const morning = new CalendarDay(Date.UTC(2026, 9, 1, 9));
        const evening = new CalendarDay(Date.UTC(2026, 9, 1, 17));

        expect(equalEitherWay(morning, evening, comparingDatesByTime)).toBe(false);
        expect(equalEitherWay(morning, evening)).toBe(true);
    });

    test("an object with an equals() method is still compared by that method, so a value object holding a date compares it by identity, inside a document too", () => {
        const due = new Date(Date.UTC(2026, 9, 1, 10));
        const copyOfDue = new Date(due.getTime());

        expect(equalEitherWay(DueBy.create(due), DueBy.create(copyOfDue), comparingDatesByTime)).toBe(false);
        expect(equalEitherWay({ deadline: DueBy.create(due) }, { deadline: DueBy.create(copyOfDue) }, comparingDatesByTime)).toBe(false);
        expect(equalEitherWay(DueBy.create(due), DueBy.create(due), comparingDatesByTime)).toBe(true);
    });

    test("the time is read off the date itself, so a class overriding getTime() cannot make two times equal", () => {
        expect(equalEitherWay(new EpochReportingDate(1_000), new EpochReportingDate(2_000), comparingDatesByTime)).toBe(false);
        expect(equalEitherWay(new EpochReportingDate(1_000), new EpochReportingDate(1_000), comparingDatesByTime)).toBe(true);
    });

    test("every other value compares as equals() compares it", () => {
        const map = new Map([["a", 1]]);

        expect([
            equalEitherWay(new Uint8Array([1, 2]), Buffer.from([1, 2]), comparingDatesByTime),
            equalEitherWay({ name: "Ada", tags: ["admin"] }, { tags: ["admin"], name: "Ada" }, comparingDatesByTime),
            equalEitherWay(Instant.fromEpochMilliseconds(5), Instant.fromEpochMilliseconds(5), comparingDatesByTime),
            equalEitherWay(Number.NaN, Number.NaN, comparingDatesByTime),
            equalEitherWay(map, map, comparingDatesByTime),
        ]).toEqual([true, true, true, true, true]);
        expect([
            equalEitherWay(map, new Map([["a", 1]]), comparingDatesByTime),
            equalEitherWay({ name: "Ada" }, { name: "Ada", role: "admin" }, comparingDatesByTime),
            equalEitherWay(new Temperature(20), new Reading(20), comparingDatesByTime),
            equalEitherWay(7, "7", comparingDatesByTime),
        ]).toEqual([false, false, false, false]);
    });

    test("a cycle holding a Date ends, its date compared by time", () => {
        const left: Record<string, unknown> = { at: new Date(0) };
        const right: Record<string, unknown> = { at: new Date(0) };

        left["self"] = left;
        right["self"] = right;

        expect(equalEitherWay(left, right, comparingDatesByTime)).toBe(true);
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
