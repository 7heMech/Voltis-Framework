import { describe, expect, test } from "bun:test";
import { types } from "node:util";

import { HandedOutDate } from "@voltis/modules/Database/Orm/UnitOfWork/HandedOutDate";
import { OwnedValueCopier } from "@voltis/modules/Database/Orm/UnitOfWork/OwnedValueCopier";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { OwnedObjectLookup } from "@voltis/modules/Database/Orm/Types/OwnedObjectLookup";
import type { RequestOwnership } from "@voltis/modules/Database/Orm/Types/RequestOwnership";

/**
 * The date an object a request owns hands out for a `Date` it holds: a
 * real `Date`, since a proxy cannot stand in for one, whose setters
 * write an edit through to the held date once the owner's check lets
 * them, so a date edited in place behaves as a plain one does. The
 * owner's check is stood in for by a function that counts its calls, or
 * one that refuses, so each case says what the owner answered.
 */

/** The refusal a check throws, standing in for the owner's. */
class NotUsableHereError extends Error
{
    public constructor()
    {
        super("not usable here");
        this.name = "NotUsableHereError";
    }
}

/** A Date subclass whose own setter does more than set the day, as a domain's date might. */
class Deadline extends Date
{
    public override setUTCDate(date: number): number
    {
        this.setUTCHours(17, 0, 0, 0);

        return super.setUTCDate(date);
    }
}

/** Every setter a `Date` offers, with arguments that move the time the date holds. */
const SETTER_ARGUMENTS: Readonly<Record<string, readonly number[]>> = {
    setTime: [Date.UTC(2030, 5, 15, 12, 30, 45, 678)],
    setMilliseconds: [678],
    setUTCMilliseconds: [678],
    setSeconds: [45, 678],
    setUTCSeconds: [45, 678],
    setMinutes: [30, 45],
    setUTCMinutes: [30, 45],
    setHours: [12, 30],
    setUTCHours: [12, 30],
    setDate: [15],
    setUTCDate: [15],
    setMonth: [5, 15],
    setUTCMonth: [5, 15],
    setFullYear: [2030, 5, 15],
    setUTCFullYear: [2030, 5, 15],
    setYear: [2030],
};

/** The setters `Date.prototype` defines: every way to change the time a date holds. */
const DATE_SETTER_NAMES: readonly string[] = Object.getOwnPropertyNames(Date.prototype).filter((propertyName) => propertyName.startsWith("set"));

/** The time every case's held date starts at: the last millisecond of 1999. */
const HELD_TIME: number = Date.UTC(1999, 11, 31, 23, 59, 59, 999);

/** A lookup for the value copier under which no object is owned. */
const NOTHING_OWNED: OwnedObjectLookup = {
    ownershipOf: function(_candidate: object): RequestOwnership
    {
        return "none";
    },
    requireUsable: function(_candidate: object): void
    {
        // Nothing is owned, so nothing is refused.
    },
};

/** Calls the setter named `setterName` on `date`, handing back what it returned. */
function callSetter(date: Date, setterName: string, setterArguments: readonly number[]): unknown
{
    const setter = Reflect.get(date, setterName) as (...callArguments: unknown[]) => unknown;

    return Reflect.apply(setter, date, setterArguments);
}

/** A check that lets every edit through, counting how often it was asked. */
function countingCheck(): { readonly check: () => void; readonly calls: () => number }
{
    let callCount = 0;

    return {
        check: function(): void
        {
            callCount += 1;
        },
        calls: function(): number
        {
            return callCount;
        },
    };
}

describe("HandedOutDate", () => {
    test("covers every setter a Date offers, so no way of changing the time skips the write-through", () => {
        expect([...DATE_SETTER_NAMES].sort()).toEqual(Object.keys(SETTER_ARGUMENTS).sort());
    });

    test.each(Object.entries(SETTER_ARGUMENTS))("%s sets the held date as it would a plain date, after one check, and the copy with it", (setterName, setterArguments) => {
        const held = new Date(HELD_TIME);
        const plain = new Date(HELD_TIME);
        const owner = countingCheck();
        const handedOut = HandedOutDate.of(held, owner.check);

        const returned = callSetter(handedOut, setterName, setterArguments);
        const expectedTime = callSetter(plain, setterName, setterArguments);

        expect([held.getTime(), handedOut.getTime(), returned, owner.calls()]).toEqual([expectedTime, expectedTime, expectedTime, 1]);
        expect(expectedTime).not.toBe(HELD_TIME);
    });

    test("checks before it sets anything: an edit the owner refuses leaves the held date and the copy as they were", () => {
        const held = new Date(HELD_TIME);
        const handedOut = HandedOutDate.of(held, () =>
        {
            throw new NotUsableHereError();
        });

        FailureCapture.thrown(() => handedOut.setUTCFullYear(2030), NotUsableHereError);
        FailureCapture.thrown(() => handedOut.setTime(0), NotUsableHereError);

        expect([held.getTime(), handedOut.getTime()]).toEqual([HELD_TIME, HELD_TIME]);
    });

    test("is a real Date of the held date's class, to the millisecond, so new Date(), structuredClone(), util.types.isDate() and test matchers take it as one", () => {
        const held = new Deadline(HELD_TIME);
        const handedOut = HandedOutDate.of(held, countingCheck().check);

        expect(handedOut).not.toBe(held);
        expect([new Date(handedOut).getTime(), structuredClone(handedOut).getTime(), handedOut.valueOf()]).toEqual([HELD_TIME, HELD_TIME, HELD_TIME]);
        expect([types.isDate(handedOut), Object.prototype.toString.call(handedOut), Object.getPrototypeOf(handedOut) === Deadline.prototype]).toEqual([true, "[object Date]", true]);
        expect([Object.keys(handedOut), JSON.stringify(handedOut)]).toEqual([[], JSON.stringify(new Date(HELD_TIME))]);
        expect(handedOut).toEqual(new Date(HELD_TIME));
    });

    test("sets the held date through the held date's own setter, so a subclass's override runs on it", () => {
        const held = new Deadline(HELD_TIME);
        const handedOut = HandedOutDate.of(held, countingCheck().check);

        handedOut.setUTCDate(15);

        expect([held.toISOString(), handedOut.toISOString()]).toEqual(["1999-12-15T17:00:00.000Z", "1999-12-15T17:00:00.000Z"]);
    });

    test("keeps each setter's name and arity", () => {
        const handedOut = HandedOutDate.of(new Date(HELD_TIME), countingCheck().check);
        const describeSetter = (date: Date, setterName: string): readonly [unknown, unknown] =>
        {
            const setter = Reflect.get(date, setterName) as { readonly name: unknown; readonly length: unknown };

            return [setter.name, setter.length];
        };

        for (const setterName of DATE_SETTER_NAMES)
        {
            expect(describeSetter(handedOut, setterName)).toEqual(describeSetter(new Date(0), setterName));
        }
    });

    test("a setter borrowed onto another date sets that date alone, and asks the owner nothing", () => {
        const held = new Date(HELD_TIME);
        const owner = countingCheck();
        const handedOut = HandedOutDate.of(held, owner.check);
        const otherDate = new Date(0);

        handedOut.setUTCFullYear.call(otherDate, 2030);

        expect([otherDate.getUTCFullYear(), held.getTime(), handedOut.getTime(), owner.calls()]).toEqual([2030, HELD_TIME, HELD_TIME, 0]);
    });

    test("a setter called on the copy through Date.prototype changes the copy alone, until it is levelled", () => {
        const held = new Date(HELD_TIME);
        const handedOut = HandedOutDate.of(held, countingCheck().check);

        Date.prototype.setUTCFullYear.call(handedOut, 2030);

        expect([held.getUTCFullYear(), handedOut.getUTCFullYear()]).toEqual([1999, 2030]);
    });

    test("levelled() sets a copy back to the held date's time, undoing a setter called through Date.prototype, and hands a plain date back as it is", () => {
        const held = new Date(HELD_TIME);
        const handedOut = HandedOutDate.of(held, countingCheck().check);
        const plain = new Date(0);

        Date.prototype.setUTCFullYear.call(handedOut, 2030);

        expect([HandedOutDate.levelled(handedOut), handedOut.getTime(), held.getTime()]).toEqual([handedOut, HELD_TIME, HELD_TIME]);
        expect([HandedOutDate.levelled(plain), plain.getTime()]).toEqual([plain, 0]);
    });

    test("a copy the value copier makes of it is a plain date, which writes through to nothing", () => {
        const held = new Date(HELD_TIME);
        const owner = countingCheck();
        const stored = OwnedValueCopier.copyIn({ formedOn: HandedOutDate.of(held, owner.check) }, NOTHING_OWNED);

        stored.formedOn.setUTCFullYear(2030);

        expect([Object.getOwnPropertyNames(stored.formedOn), held.getTime(), owner.calls()]).toEqual([[], HELD_TIME, 0]);
    });
});
