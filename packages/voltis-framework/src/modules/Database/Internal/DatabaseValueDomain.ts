import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The runtime twin of `DatabaseValue` at the builder's bind boundary.
 * The type is a lens the declaration guarantees for TypeScript
 * callers; a JavaScript caller, or a cast, can hand a bind any object
 * — an ordering, a builder, an un-awaited promise — and the driver
 * would serialise it as a JSON document, so a text column would store
 * it and a comparison would match nothing, silently. The boundary
 * therefore validates to the declared domain: a primitive, `null`, a
 * datetime primitive, a `Date`, bytes, an array of these (elements
 * checked), or a plain object — a JSON document, whose interior is
 * the caller's own (a primitive inside it serialises through its
 * `toJSON()`, the honest form). `undefined` is refused as the Sql
 * layer refuses it: `null` is SQL NULL.
 */
export class DatabaseValueDomain
{
    public static require(value: readonly unknown[]): readonly DatabaseValue[];
    public static require(value: unknown): DatabaseValue;
    public static require(value: unknown): DatabaseValue
    {
        if (DatabaseValueDomain.isValue(value))
        {
            return value;
        }

        throw new QueryBuildError(`${DatabaseValueDomain.describeRefused(value)} is not a database value — ${DatabaseValueDomain.remedyFor(value)}`);
    }

    private static isValue(value: unknown): value is DatabaseValue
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
            return value.every((element) => DatabaseValueDomain.isValue(element));
        }

        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }

    private static describeRefused(value: unknown): string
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

    private static remedyFor(value: unknown): string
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
