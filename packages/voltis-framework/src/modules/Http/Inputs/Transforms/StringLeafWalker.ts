/**
 * Recursively applies a per-leaf function to every string value within a parsed
 * request-input structure (plain objects and arrays), transforming the structure in
 * place and returning its root. The built-in input transforms (`TrimStrings`,
 * `ConvertEmptyStringsToNull`) are each a one-line leaf function over this single safe
 * traversal, so nested JSON and (once nested form parsing lands) nested form bodies are
 * handled identically and for free.
 *
 * Safety contract:
 * - Only plain objects and arrays are recursed into. A `File` part, a `Date`, or any
 *   other non-plain object is returned untouched — a multipart file is never walked.
 * - Prototype-pollution safe. `JSON.parse` can surface `__proto__` as an own data key;
 *   writing it back through a bare assignment could reach `Object.prototype`'s setter,
 *   so the dangerous keys (`__proto__`, `constructor`, `prototype`) are written with an
 *   own-property definition rather than plain assignment.
 * - Values are transformed in place (the parsed structure is mutated once), so the same
 *   transformed data is visible through every accessor that shares it.
 */
export class StringLeafWalker
{
    private static readonly forbiddenKeys: ReadonlySet<string> = new Set([
        "__proto__",
        "constructor",
        "prototype",
    ]);

    public static walk(value: unknown, transformLeaf: (leaf: string) => unknown): unknown
    {
        if (typeof value === "string")
        {
            return transformLeaf(value);
        }

        if (Array.isArray(value))
        {
            StringLeafWalker.walkArray(value, transformLeaf);
            return value;
        }

        if (StringLeafWalker.isPlainObject(value))
        {
            StringLeafWalker.walkObject(value, transformLeaf);
            return value;
        }

        return value;
    }

    private static walkArray(items: unknown[], transformLeaf: (leaf: string) => unknown): void
    {
        for (let index = 0; index < items.length; index++)
        {
            items[index] = StringLeafWalker.walk(items[index], transformLeaf);
        }
    }

    private static walkObject(record: Record<string, unknown>, transformLeaf: (leaf: string) => unknown): void
    {
        for (const key of Object.keys(record))
        {
            const transformed = StringLeafWalker.walk(record[key], transformLeaf);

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

        // Plain object literals and `JSON.parse` results have `Object.prototype`; the
        // body view's null-prototype record has `null`. Anything else (File, Date, a
        // class instance) is deliberately left untouched.
        return prototype === Object.prototype || prototype === null;
    }
}
