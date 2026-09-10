import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The runtime twin of `DatabaseValue` — the ONE judge of what a bind
 * may carry, consulted at every bind boundary: the builder's operand
 * funnel, and the raw compilers' positional, named and template
 * parameters. The type is a lens the declaration guarantees for
 * TypeScript callers; a JavaScript caller, or a cast, can hand a bind
 * any object — an ordering, a builder, an un-awaited promise — and
 * the driver would serialise it as a JSON document, so a text column
 * would store it and a comparison would match nothing, silently. The
 * domain is therefore validated where the value is bound: a primitive,
 * `null`, a datetime primitive, a `Date`, bytes, an array of these
 * (elements checked), or a plain object — a JSON document, whose
 * interior is the caller's own (a primitive inside it serialises
 * through its `toJSON()`, the honest form). `undefined` is refused
 * as every path refuses it: `null` is SQL NULL. Each boundary throws
 * its own error class with the sentence composed here, so the wording
 * is one wording wherever a value is refused.
 */
export class DatabaseValueDomain
{
    public static isValue(value: unknown): value is DatabaseValue
    {
        switch (typeof value)
        {
            case "string":
            case "number":
            case "bigint":
            case "boolean":
                return true;
            case "object":
                break;
            default:
                return false;
        }

        if (value === null || value instanceof Uint8Array || value instanceof Date)
        {
            return true;
        }

        if (value instanceof Instant || value instanceof LocalDate || value instanceof LocalDateTime || value instanceof LocalTime)
        {
            return true;
        }

        if (Array.isArray(value))
        {
            return DatabaseValueDomain.isValueList(value);
        }

        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }

    /** Every element a value — an `in()` list, a positional parameter array. */
    public static isValueList(values: readonly unknown[]): values is readonly DatabaseValue[]
    {
        return values.every((element) => DatabaseValueDomain.isValue(element));
    }

    /** The refusal as one sentence: what was received, and what to do instead. */
    public static refusal(value: unknown): string
    {
        return `${DatabaseValueDomain.describe(value)} is not a database value — ${DatabaseValueDomain.remedy(value)}`;
    }

    /** What was received, without its content: `undefined`, `a Promise`, `a function`, `an instance of a class`, … */
    public static describe(value: unknown): string
    {
        if (value === undefined)
        {
            return "undefined";
        }

        if (value instanceof Promise)
        {
            return "a Promise";
        }

        if (Array.isArray(value))
        {
            return "an array holding a non-value element";
        }

        return typeof value === "object" ? "an instance of a class" : `a ${typeof value}`;
    }

    /** What to do instead, for the value received. */
    public static remedy(value: unknown): string
    {
        if (value === undefined)
        {
            return "use null for SQL NULL";
        }

        if (value instanceof Promise)
        {
            return "await it before binding";
        }

        return "a bind takes a primitive, null, a datetime primitive, a Date, bytes, an array of these, or a plain object for a JSON " +
            "column; an ordering, a builder or another class instance would reach the driver serialised as a JSON document";
    }
}
