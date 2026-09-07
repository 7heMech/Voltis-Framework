import { AggregateCall } from "@voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { AggregateExpression } from "@voltis/modules/Database/Query/Expressions/AggregateExpression";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * What Postgres returns: a float column's sum is float8 (`number`);
 * every integer or numeric column's is int8 / numeric (a `string` under
 * the pinned contract — ask for `.asNumber()` when the domain is
 * small). A derived numeric expression carries no SQL type, so it
 * takes the integer answer.
 */
type SumResultOf<Argument> = Argument extends { readonly $sqlType: "float4" | "float8" } ? number : string;

/** `sum(expression)` — nullable (no rows → NULL), landing under `sum`. */
export function sum<Argument extends Expression<unknown, string, boolean>>(
    expression: Argument
): AggregateExpression<SumResultOf<Argument> | null, Argument["$refs"], false, "sum">
{
    return AggregateCall.build<SumResultOf<Argument> | null, Argument["$refs"], false, "sum">(
        AggregateName.Sum,
        expression,
        { family: ColumnFamily.Numeric, decode: DeclaredDecode.None, isNeverNull: false },
        "sum"
    );
}
