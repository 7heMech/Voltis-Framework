/**
 * How a comparison judges two `Date`s: `identity`, each equal only to
 * itself, as anything no other rule covers is; `time`, two of one class
 * equal when they hold the same time.
 */
type DateComparison = "identity" | "time";

/**
 * The value-equality judge, with two entry points that share every
 * rule but one: `equals()`, which `ValueObject.equals` asks whether two
 * wrapped values are the same value, and `equalsComparingDatesByTime()`,
 * which the unit of work asks whether a value changed since its
 * snapshot. `equals()` judges by these rules:
 *
 * - Primitives by `===`, except that `NaN` equals `NaN`, so every value
 *   equals itself.
 * - `Uint8Array`s byte by byte.
 * - Arrays element by element. A hole reads as `undefined`, as any
 *   element read does, so `[1, , 3]` equals `[1, undefined, 3]`;
 *   `JSON.stringify` writes both as `null`.
 * - Plain objects, the shape JSON decodes to (whose prototype is
 *   `Object.prototype` or `null`), by key set and recursion: both sides
 *   show the same own enumerable string keys, each holding an equal
 *   value. A hidden (non-enumerable) key or a symbol key is compared on
 *   neither side, as `JSON.stringify` writes neither, and an `equals`
 *   key is data like any other, never called.
 * - Any other object with an `equals()` method, its own or inherited
 *   (value objects, entities and the datetime primitives), by that
 *   method, when both sides carry one and share a prototype: the left
 *   side's is called, and only `true` counts.
 * - Anything else (a `Date`, a `Map`, an instance with no `equals()`)
 *   only to itself.
 *
 * A cycle through arrays or plain objects is safe: a pair already being
 * compared further up the walk counts as equal, so the walk ends.
 *
 * `equalsComparingDatesByTime()` keeps every rule but one: two `Date`s
 * of one class are equal when they hold the same time, one whose class
 * has an `equals()` of its own included, and two invalid dates are
 * equal, as `NaN` is to `NaN`. The rule holds at every depth the walk
 * reaches — inside arrays and plain objects — but an object with an
 * `equals()` method, a value object say, is still compared by that
 * method, so a date it holds compares as `equals()` compares it, by
 * identity. It is for comparing a value with a copy of it, as a
 * snapshot is: a copy of a date is never the date itself, so identity
 * would find every copied date changed, while sharing the date instead
 * would let an edit made in place to it reach the copy too.
 */
export class StructuralEquality
{
    public static equals(left: unknown, right: unknown): boolean
    {
        return StructuralEquality.compare(left, right, new Map<object, Set<object>>(), "identity");
    }

    public static equalsComparingDatesByTime(left: unknown, right: unknown): boolean
    {
        return StructuralEquality.compare(left, right, new Map<object, Set<object>>(), "time");
    }

    private static compare(
        left: unknown,
        right: unknown,
        pairsInProgress: Map<object, Set<object>>,
        dateComparison: DateComparison
    ): boolean
    {
        if (left === right)
        {
            return true;
        }

        if (typeof left === "number" && typeof right === "number")
        {
            return Number.isNaN(left) && Number.isNaN(right);
        }

        if (typeof left !== "object" || typeof right !== "object" || left === null || right === null)
        {
            return false;
        }

        if (left instanceof Uint8Array || right instanceof Uint8Array)
        {
            return left instanceof Uint8Array && right instanceof Uint8Array
                && StructuralEquality.compareBytes(left, right);
        }

        if (Array.isArray(left) || Array.isArray(right))
        {
            return Array.isArray(left) && Array.isArray(right) && StructuralEquality.compareGuardingCycles(
                left,
                right,
                pairsInProgress,
                () => StructuralEquality.compareArrays(left, right, pairsInProgress, dateComparison)
            );
        }

        // Ahead of the equals() rule: a copy of a date, or its JSON, carries
        // its time, whatever its class's own equality calls the same.
        if (dateComparison === "time" && (left instanceof Date || right instanceof Date))
        {
            return left instanceof Date && right instanceof Date && StructuralEquality.compareDates(left, right);
        }

        if (StructuralEquality.isPlainObject(left) && StructuralEquality.isPlainObject(right))
        {
            return StructuralEquality.compareGuardingCycles(
                left,
                right,
                pairsInProgress,
                () => StructuralEquality.comparePlainObjects(left, right, pairsInProgress, dateComparison)
            );
        }

        return StructuralEquality.compareByEqualsMethods(left, right);
    }

    /**
     * Two objects, not both plain, by their `equals()` methods: equal
     * only when both sides carry one, own or inherited, and share a
     * prototype, and the left side's answers `true`. So an object whose
     * method the other side lacks, one held as a hidden own key
     * included, is unequal to it whichever side asks, and an object
     * with no method, a `Date` or a `Map` among them, equals no other
     * object. The right side's method is read only once the prototypes
     * match.
     */
    private static compareByEqualsMethods(left: object, right: object): boolean
    {
        const leftEquals: unknown = Reflect.get(left, "equals");

        if (typeof leftEquals !== "function" || Object.getPrototypeOf(left) !== Object.getPrototypeOf(right))
        {
            return false;
        }

        return typeof Reflect.get(right, "equals") === "function" && leftEquals.call(left, right) === true;
    }

    /**
     * Whether two dates are of one class and hold the same time, each
     * time read off the date itself, never through a method a subclass
     * could override. An invalid date holds `NaN`, so two of them are
     * equal, as every value equals itself; a date's time is never `-0`,
     * so `Object.is` is exact.
     */
    private static compareDates(left: Date, right: Date): boolean
    {
        return Object.getPrototypeOf(left) === Object.getPrototypeOf(right)
            && Object.is(Date.prototype.getTime.call(left), Date.prototype.getTime.call(right));
    }

    private static compareBytes(left: Uint8Array, right: Uint8Array): boolean
    {
        if (left.length !== right.length)
        {
            return false;
        }

        for (let index = 0; index < left.length; index += 1)
        {
            if (left[index] !== right[index])
            {
                return false;
            }
        }

        return true;
    }

    private static compareArrays(
        left: readonly unknown[],
        right: readonly unknown[],
        pairsInProgress: Map<object, Set<object>>,
        dateComparison: DateComparison
    ): boolean
    {
        if (left.length !== right.length)
        {
            return false;
        }

        for (let index = 0; index < left.length; index += 1)
        {
            if (StructuralEquality.compare(left[index], right[index], pairsInProgress, dateComparison) === false)
            {
                return false;
            }
        }

        return true;
    }

    private static comparePlainObjects(
        left: object,
        right: object,
        pairsInProgress: Map<object, Set<object>>,
        dateComparison: DateComparison
    ): boolean
    {
        const leftKeys = Object.keys(left);

        if (StructuralEquality.isSameKeySet(leftKeys, Object.keys(right)) === false)
        {
            return false;
        }

        for (const key of leftKeys)
        {
            if (StructuralEquality.compare(Reflect.get(left, key), Reflect.get(right, key), pairsInProgress, dateComparison) === false)
            {
                return false;
            }
        }

        return true;
    }

    /**
     * Whether two objects' own enumerable keys, listed once each as
     * `Object.keys()` lists them, are the same set: the same count, and
     * every left key among the right's. A key a side hides is not in
     * that side's list, so it never stands in for one the other side
     * shows.
     */
    private static isSameKeySet(leftKeys: readonly string[], rightKeys: readonly string[]): boolean
    {
        if (leftKeys.length !== rightKeys.length)
        {
            return false;
        }

        const rightKeySet = new Set(rightKeys);

        return leftKeys.every((key) => rightKeySet.has(key));
    }

    /**
     * Runs `compareContents` unless this exact pair is already being
     * compared further up the walk, which only a cycle can cause; that
     * pair counts as equal, which is what ends the walk.
     */
    private static compareGuardingCycles(
        left: object,
        right: object,
        pairsInProgress: Map<object, Set<object>>,
        compareContents: () => boolean
    ): boolean
    {
        let rightsInProgress = pairsInProgress.get(left);

        if (rightsInProgress === undefined)
        {
            rightsInProgress = new Set<object>();
            pairsInProgress.set(left, rightsInProgress);
        }

        if (rightsInProgress.has(right))
        {
            return true;
        }

        rightsInProgress.add(right);

        try
        {
            return compareContents();
        }
        finally
        {
            rightsInProgress.delete(right);
        }
    }

    /** The shape JSON decodes to: an object whose prototype is `Object.prototype` or `null`. */
    private static isPlainObject(value: object): boolean
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
