import type { ArrayExpression } from "@voltis/modules/Database/Query/Expressions/ArrayExpression";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";

/** The array family's operators (one dimension). */
export interface ArrayOperators<Refs extends string, Element>
{
    contains(other: readonly Element[]): BooleanExpression<Refs>;
    containedBy(other: readonly Element[]): BooleanExpression<Refs>;
    overlaps(other: readonly Element[]): BooleanExpression<Refs>;
    includes(element: Element): BooleanExpression<Refs>;
    length(): NumericExpression<number | null, Refs>;
    append(element: Element): ArrayExpression<readonly Element[], Refs>;
    prepend(element: Element): ArrayExpression<readonly Element[], Refs>;
    remove(element: Element): ArrayExpression<readonly Element[], Refs>;
}
