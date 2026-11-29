import type { StringLeafTransform } from "@voltis/modules/Utilities/StringLeafWalker/Types/StringLeafTransform";

/**
 * Recursively applies a per-leaf function to every string value within a nested
 * plain-object / array structure, transforming the structure in place and returning its
 * root. It is a small, module-agnostic traversal primitive: give it any parsed value and a
 * one-line leaf function, and every string reachable through plain objects and arrays is
 * replaced by that function's result, while everything else is left exactly as it was.
 *
 * The leaf function is also given the leaf's key: the name of the object property the
 * string is the value of. A string inside an array has the key of the property that holds
 * the array, so every element of `tags: ["a", "b"]` has the key `tags`. A string that is
 * the root value, or that sits in an array no property holds, has the key `null`.
 *
 * The HTTP input transforms are the canonical example consumer — `TrimStrings`
 * (`leaf.trim()`) and `ConvertEmptyStringsToNull` (`leaf === "" ? null : leaf`) are each a
 * one-line leaf function over this single safe traversal — but the walker itself knows
 * nothing about HTTP; it is just string-leaf arithmetic over a nested structure.
 *
 * Safety contract:
 * - Only plain objects and arrays are recursed into. A `File`, a `Date`, or any other
 *   non-plain object is returned untouched — a class instance or multipart file is never
 *   walked.
 * - Prototype-pollution safe. `JSON.parse` can surface `__proto__` as an own data key;
 *   writing it back through a bare assignment could reach `Object.prototype`'s setter,
 *   so the dangerous keys (`__proto__`, `constructor`, `prototype`) are written with an
 *   own-property definition rather than plain assignment.
 * - Values are transformed in place (the structure is mutated once) and the root is
 *   returned, so the same transformed data is visible through every accessor that shares
 *   it. A caller passing its own object will see that object mutated.
 */
export class StringLeafWalker
{
    public static readonly displayName: string = "StringLeafWalker";

    private static readonly forbiddenKeys: ReadonlySet<string> = new Set([
        "__proto__",
        "constructor",
        "prototype",
    ]);

    public static walk(value: unknown, transformLeaf: StringLeafTransform): unknown
    {
        return StringLeafWalker.walkUnderKey(value, null, transformLeaf);
    }

    /** Walks `value`, which sits under the property `key`, or under none when `key` is `null`. */
    private static walkUnderKey(value: unknown, key: string | null, transformLeaf: StringLeafTransform): unknown
    {
        if (typeof value === "string")
        {
            return transformLeaf(value, key);
        }

        if (Array.isArray(value))
        {
            StringLeafWalker.walkArray(value, key, transformLeaf);
            return value;
        }

        if (StringLeafWalker.isPlainObject(value))
        {
            StringLeafWalker.walkObject(value, transformLeaf);
            return value;
        }

        return value;
    }

    /** Every element keeps `key`, the key of the property that holds the array. */
    private static walkArray(items: unknown[], key: string | null, transformLeaf: StringLeafTransform): void
    {
        for (let index = 0; index < items.length; index++)
        {
            items[index] = StringLeafWalker.walkUnderKey(items[index], key, transformLeaf);
        }
    }

    private static walkObject(record: Record<string, unknown>, transformLeaf: StringLeafTransform): void
    {
        for (const key of Object.keys(record))
        {
            const transformed = StringLeafWalker.walkUnderKey(record[key], key, transformLeaf);

            if (StringLeafWalker.forbiddenKeys.has(key))
            {
                Object.defineProperty(record, key, {
                    value: transformed,
                    writable: true,
                    enumerable: true,
                    configurable: true,
                });

                continue;
            }

            record[key] = transformed;
        }
    }

    private static isPlainObject(value: unknown): value is Record<string, unknown>
    {
        if (value === null || typeof value !== "object")
        {
            return false;
        }

        const prototype = Object.getPrototypeOf(value);

        // Plain object literals and `JSON.parse` results have `Object.prototype`; a
        // null-prototype record (e.g. an HTTP body view) has `null`. Anything else (File,
        // Date, a class instance) is deliberately left untouched.
        return prototype === Object.prototype || prototype === null;
    }
}
