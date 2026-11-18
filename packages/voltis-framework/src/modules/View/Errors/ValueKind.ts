/**
 * Names a value by its kind, for an error message that must say what was
 * found without repeating its content, which may have come from a
 * visitor.
 */
export class ValueKind
{
    public static readonly displayName: string = "ValueKind";

    /**
     * The kind of `value` as it reads in a sentence: `null`, `undefined`,
     * `text`, `a Promise`, `an array`, `an object`, `a function`, or
     * `a number`, `a boolean` and the like.
     */
    public static of(value: unknown): string
    {
        if (value === null || value === undefined)
        {
            return String(value);
        }
        else if (typeof value === "string")
        {
            return "text";
        }
        else if (ValueKind.isPromise(value))
        {
            return "a Promise";
        }
        else if (Array.isArray(value))
        {
            return "an array";
        }
        else if (typeof value === "object")
        {
            return "an object";
        }

        return `a ${typeof value}`;
    }

    /** Whether `value` is a Promise, or anything else that can be awaited. */
    public static isPromise(value: unknown): boolean
    {
        return typeof value === "object"
            && value !== null
            && typeof (value as { then?: unknown }).then === "function";
    }
}
