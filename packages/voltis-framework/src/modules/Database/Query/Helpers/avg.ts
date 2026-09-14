import { AggregateCall } from "@voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { AggregateExpression } from "@voltis/modules/Database/Query/Expressions/AggregateExpression";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * What Postgres returns: a float column's avg is float8 (`number`);
 * every integer or numeric column's is numeric — a `string` under the
 * pinned contract, exact to the scale the server computed. An average
 * is rarely whole, and `.asNumber()` is an INTEGER decode that throws
 * on a fraction, so read the string or divide in the application when
 * a JavaScript number is what you want. A derived numeric expression
 * carries no SQL type, so its result is TYPED as the string case —
 * the conservative lens; the cell itself arrives as whatever the
 * server computed (a number for a float-derived expression).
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
