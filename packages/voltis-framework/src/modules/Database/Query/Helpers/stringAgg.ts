import { AggregateExpression } from "#voltis/modules/Database/Query/Expressions/AggregateExpression";
import { AggregateName } from "#voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { FamilyExpressionFactory } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { LensCast } from "#voltis/modules/Database/Query/Expressions/Internal/LensCast";
import type { AggregateOf } from "#voltis/modules/Database/Query/Expressions/Types/AggregateLens";
import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";

/** `string_agg(expression, $delimiter)` — nullable, landing under `stringAgg`. */
export function stringAgg<Refs extends string>(
    expression: Expression<string | null, Refs, boolean>,
    delimiter: string
): AggregateOf<"text", string | null, Refs, false, "stringAgg">
{
    FamilyExpressionFactory.requireUnencrypted("stringAgg()", [expression]);

    return LensCast.narrow(new AggregateExpression<string | null, Refs, false, "stringAgg">({
        node: {
            kind: "aggregate",
            name: AggregateName.StringAgg,
            arguments: [expression.node, { kind: "bind", value: delimiter, castTo: null }],
            distinct: false,
            filter: null,
        },
        referencedAliases: expression.referencedAliases,
        family: ColumnFamily.Text,
        decode: DeclaredDecode.None,
        isNeverNull: false,
        defaultKey: "stringAgg",
    }, expression.family));
}
