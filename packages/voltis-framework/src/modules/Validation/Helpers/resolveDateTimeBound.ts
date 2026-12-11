import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";
import { resolveRefOrValue } from "#voltis/modules/Validation/Helpers/resolveRefOrValue";
import type { DateTimeComparand } from "#voltis/modules/Validation/Types/DateTimeComparand";
import type { DateTimeParser } from "#voltis/modules/Validation/Types/DateTimeParser";

/**
 * Resolve a datetime comparand against the runtime validation context.
 *
 * Three input shapes are supported, matching `DateTimeComparand`:
 *  - A parsed instance of the target type → returned as-is.
 *  - An ISO 8601 string → coerced via the supplied `parser`. A `null`
 *    return from the parser is propagated so the rule can surface it
 *    as a clean validation failure.
 *  - A `FieldReference` → resolved through `resolveRefOrValue`, which
 *    walks `context.rootData` by the reference's dot-path. If the
 *    resolved value is itself a string it is re-parsed; if it is
 *    `undefined` / `null` (missing path) this helper returns `null`.
 *
 * Centralising this lookup keeps every datetime rule (`after`,
 * `before`, `afterOrEqual`, `beforeOrEqual`, `between`) free of
 * type-juggling boilerplate.
 */
export function resolveDateTimeBound<ValueType>(
    bound: DateTimeComparand<ValueType>,
    parser: DateTimeParser<ValueType>,
    context: ValidationContext
): ValueType | null
{
    const resolved = resolveRefOrValue<ValueType | string>(bound, context);

    if (resolved === undefined || resolved === null)
    {
        return null;
    }

    if (typeof resolved === "string")
    {
        return parser(resolved);
    }

    return resolved;
}
