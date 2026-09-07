import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * On EVERY column, nullable or not: the left-join anti-join idiom
 * tests a not-null column for the NULL a missing join row leaves.
 */
export interface NullableOperators<Refs extends string>
{
    isNull(): BooleanExpression<Refs>;
    isNotNull(): BooleanExpression<Refs>;
}
