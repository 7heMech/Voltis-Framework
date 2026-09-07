import { AggregateCall } from "@voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { AggregateExpression } from "@voltis/modules/Database/Query/Expressions/AggregateExpression";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * What Postgres returns: a float column's avg is float8 (`number`);
 * every integer or numeric column's is int8 / numeric (a `string` under
 * the pinned contract — ask for `.asNumber()` when the domain is
 * small). A derived numeric expression carries no SQL type, so it
 * takes the integer answer.
 */
type AvgResultOf<Argument> = Argument extends { readonly $sqlType: "float4" | "float8" } ? number : string;

/** `avg(expression)` — nullable (no rows → NULL), landing under `avg`. */
export function avg<Argument extends Expression<unknown, string, boolean>>(
    expression: Argument
): AggregateExpression<AvgResultOf<Argument> | null, Argument["$refs"], false, "avg">
{
    return AggregateCall.build<AvgResultOf<Argument> | null, Argument["$refs"], false, "avg">(
        AggregateName.Avg,
        expression,
        { family: ColumnFamily.Numeric, decode: DeclaredDecode.None, isNeverNull: false },
        "avg"
    );
}
