/**
 * The one value-equality judge, so everything that compares domain
 * values does so by the same rules. `ValueObject.equals` asks it
 * whether two wrapped values are the same value.
 *
 * - Primitives by `===`, except that `NaN` equals `NaN`, so every value
 *   equals itself.
 * - `Uint8Array`s byte by byte.
 * - Arrays element by element. A hole reads as `undefined`, as any
 *   element read does, so `[1, , 3]` equals `[1, undefined, 3]`;
 *   `JSON.stringify` writes both as `null`.
 * - Objects with an `equals()` method (value objects and the datetime
 *   primitives) by that method, when both are the same class.
 * - Plain objects, the shape JSON decodes to, by key set and recursion.
 * - Anything else (a `Date`, a `Map`, an instance with no `equals()`)
 *   only to itself.
 *
 * A cycle through arrays or plain objects is safe: a pair already being
 * compared further up the walk counts as equal, so the walk ends.
 */
export class StructuralEquality
{
    public static equals(left: unknown, right: unknown): boolean
    {
        return StructuralEquality.compare(left, right, new Map<object, Set<object>>());
    }

    private static compare(left: unknown, right: unknown, pairsInProgress: Map<object, Set<object>>): boolean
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
                () => StructuralEquality.compareArrays(left, right, pairsInProgress)
            );
        }

        const leftEquals: unknown = Reflect.get(left, "equals");

        if (typeof leftEquals === "function")
        {
            return Object.getPrototypeOf(left) === Object.getPrototypeOf(right)
                && leftEquals.call(left, right) === true;
        }

        if (StructuralEquality.isPlainObject(left) && StructuralEquality.isPlainObject(right))
        {
            return StructuralEquality.compareGuardingCycles(
                left,
                right,
                pairsInProgress,
                () => StructuralEquality.comparePlainObjects(left, right, pairsInProgress)
            );
        }

        return false;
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
        pairsInProgress: Map<object, Set<object>>
    ): boolean
    {
        if (left.length !== right.length)
        {
            return false;
        }

        for (let index = 0; index < left.length; index += 1)
        {
            if (StructuralEquality.compare(left[index], right[index], pairsInProgress) === false)
            {
                return false;
            }
        }

        return true;
    }

    private static comparePlainObjects(left: object, right: object, pairsInProgress: Map<object, Set<object>>): boolean
    {
        const leftKeys = Object.keys(left);

        if (leftKeys.length !== Object.keys(right).length)
        {
            return false;
        }

        for (const key of leftKeys)
        {
            if (Object.hasOwn(right, key) === false)
            {
                return false;
            }

            if (StructuralEquality.compare(Reflect.get(left, key), Reflect.get(right, key), pairsInProgress) === false)
            {
                return false;
            }
        }

        return true;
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
