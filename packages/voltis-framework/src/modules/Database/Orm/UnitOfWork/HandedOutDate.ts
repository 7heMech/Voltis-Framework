import { OwnedValueCopier } from "#voltis/modules/Database/Orm/UnitOfWork/OwnedValueCopier";

/** A `Date` setter, as the date's class defines it. */
type DateSetter = (this: Date, ...setterArguments: unknown[]) => number;

/**
 * Where a handed-out date's edits go: the date the owned object holds,
 * and the check an edit makes before it reaches that date.
 */
type WriteThroughTarget = {
    readonly heldDate: Date;
    readonly requireUsable: () => void;
};

/**
 * A `Date` read off an object a request owns, as the calling code holds
 * it. A date keeps its time in an internal slot, which a proxy cannot
 * stand in for — `new Date()` reads a proxy as text, dropping its
 * milliseconds, and `structuredClone()`, `util.types.isDate()` and test
 * matchers do not take one as a date — so the read hands out a copy: a
 * real `Date` of the held date's class, whose setters write through.
 * Each setter runs the check any write to the owned object makes, sets
 * the held date with the held date's own setter, and brings the copy
 * level with it. So a date edited in place changes the object it was
 * read off, in that object's request, and is refused anywhere else,
 * while the copy itself is a real `Date`.
 *
 * The held date stays the one truth: a setter called on a copy through
 * `Date.prototype` changes that copy alone, and `levelled()`, which a
 * copy handed out again goes through, sets the copy back to the held
 * date's time. The setters are the copy's own properties, none of them
 * enumerable, so the copy keeps its class's prototype.
 */
export class HandedOutDate
{
    public static readonly displayName: string = "HandedOutDate";

    // Every setter `Date.prototype` defines: the only ways to change the
    // time a date holds.
    private static readonly SETTER_NAMES: readonly string[] = Object.getOwnPropertyNames(Date.prototype)
        .filter((propertyName) => propertyName.startsWith("set"));

    // Where each copy handed out writes through to.
    private static readonly TARGETS: WeakMap<Date, WriteThroughTarget> = new WeakMap();

    // The setters every copy carries, one function for each, shared by
    // every copy.
    private static readonly WRITE_THROUGH_SETTERS: PropertyDescriptorMap = HandedOutDate.describeWriteThroughSetters();

    /**
     * A copy of `heldDate` whose setters write through to it, each once
     * `requireUsable` has returned: the check the object the date was
     * read off makes for any write.
     */
    public static of(heldDate: Date, requireUsable: () => void): Date
    {
        const handedOut = OwnedValueCopier.copyOfDate(heldDate);

        Object.defineProperties(handedOut, HandedOutDate.WRITE_THROUGH_SETTERS);
        HandedOutDate.TARGETS.set(handedOut, { heldDate: heldDate, requireUsable: requireUsable });

        return handedOut;
    }

    /**
     * `handedOut` brought level with the date it writes to, undoing
     * whatever a setter called through `Date.prototype` set on the copy
     * alone; a date no object handed out comes back as it is.
     */
    public static levelled(handedOut: Date): Date
    {
        const target = HandedOutDate.TARGETS.get(handedOut);

        if (target !== undefined)
        {
            HandedOutDate.bringLevel(handedOut, target.heldDate);
        }

        return handedOut;
    }

    private static bringLevel(handedOut: Date, heldDate: Date): void
    {
        Date.prototype.setTime.call(handedOut, Date.prototype.getTime.call(heldDate));
    }

    private static describeWriteThroughSetters(): PropertyDescriptorMap
    {
        const setterDescriptors: PropertyDescriptorMap = {};

        for (const setterName of HandedOutDate.SETTER_NAMES)
        {
            setterDescriptors[setterName] = {
                value: HandedOutDate.writeThroughSetter(setterName),
                writable: true,
                enumerable: false,
                configurable: true,
            };
        }

        return setterDescriptors;
    }

    /**
     * The setter a copy carries under `setterName`, with the name and the
     * arity of `Date.prototype`'s. Called on a copy, it sets the held date
     * — through the held date's own setter, so a subclass's override runs
     * — and then the copy from it; called on any other date, it is
     * `Date.prototype`'s.
     */
    private static writeThroughSetter(setterName: string): DateSetter
    {
        const nativeSetter = Reflect.get(Date.prototype, setterName) as DateSetter;
        const writeThrough = function(this: Date, ...setterArguments: unknown[]): number
        {
            const target = HandedOutDate.TARGETS.get(this);

            if (target === undefined)
            {
                return Reflect.apply(nativeSetter, this, setterArguments);
            }

            target.requireUsable();

            const heldSetter = Reflect.get(target.heldDate, setterName) as DateSetter;
            const heldTime = Reflect.apply(heldSetter, target.heldDate, setterArguments);

            HandedOutDate.bringLevel(this, target.heldDate);

            return heldTime;
        };

        Object.defineProperty(writeThrough, "name", { value: setterName });
        Object.defineProperty(writeThrough, "length", { value: nativeSetter.length });

        return writeThrough;
    }
}
