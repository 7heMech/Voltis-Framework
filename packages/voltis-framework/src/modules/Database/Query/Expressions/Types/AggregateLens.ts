import type { AggregateExpression } from "#voltis/modules/Database/Query/Expressions/AggregateExpression";
import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import type { WindowExpression } from "#voltis/modules/Database/Query/Expressions/WindowExpression";

/** The members every aggregate result exposes whatever its family — `$family` excluded, because the lens states it. */
type AggregateOnlyKeys =
    | "$type" | "$refs" | "$neverNull" | "$as" | "node" | "referencedAliases" | "family" | "decode" | "isNeverNull"
    | "as" | "eq" | "ne" | "in" | "notIn" | "isNull" | "isNotNull" | "isDistinctFrom" | "isNotDistinctFrom" | "asc" | "desc"
    | "filter" | "over" | "distinct";

type OrderedKeys = "gt" | "gte" | "lt" | "lte" | "between" | "notBetween";

/**
 * The lens over an aggregate result by the family of what it
 * aggregates: a numeric result keeps the whole numeric surface (the
 * runtime class extends `NumericExpression`), a temporal result keeps
 * ordering, and every other family keeps only the aggregate surface —
 * `min(users.email)` has no `gt()`, exactly as the text column has
 * none. The lens states the family it narrowed to, so an alias or a
 * named query's column over the result carries it. `Key` is the
 * default output key the helper's return type carries. An encrypted
 * argument aggregates to `never` (and is refused at the call): nothing
 * computes over ciphertext.
 */
export type AggregateOf<Family extends ColumnFamily, Type, Refs extends string, NeverNull extends boolean, Key extends string> =
    Family extends "encrypted" ? never : Family extends "numeric"
        ? AggregateExpression<Type, Refs, NeverNull, Key>
        : Family extends "temporal"
            ? Pick<AggregateExpression<Type, Refs, NeverNull, Key>, AggregateOnlyKeys | OrderedKeys> & { readonly $family: Family }
            : Pick<AggregateExpression<Type, Refs, NeverNull, Key>, AggregateOnlyKeys> & { readonly $family: Family };

/** The members every window result exposes whatever its family. */
type WindowOnlyKeys = Exclude<AggregateOnlyKeys, "filter" | "distinct">;

/** The same lens for a window function whose result type follows its argument (`lag`, `lead`, `firstValue`, `lastValue`). */
export type WindowOf<Family extends ColumnFamily, Type, Refs extends string, NeverNull extends boolean, Key extends string> =
    Family extends "encrypted" ? never : Family extends "numeric"
        ? WindowExpression<Type, Refs, NeverNull, Key>
        : Family extends "temporal"
            ? Pick<WindowExpression<Type, Refs, NeverNull, Key>, WindowOnlyKeys | OrderedKeys> & { readonly $family: Family }
            : Pick<WindowExpression<Type, Refs, NeverNull, Key>, WindowOnlyKeys> & { readonly $family: Family };
