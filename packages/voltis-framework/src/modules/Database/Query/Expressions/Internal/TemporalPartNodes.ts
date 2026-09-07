import type { CastNode, ExpressionNode, ExtractNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { DatePartField } from "@voltis/modules/Database/Query/Ast/DatePartField";

/**
 * The nodes behind a temporal's parts, shared by `TemporalExpression`
 * and `ZonedTemporalExpression`: `extract(field from x)` — the grammar
 * casts it `::int`, exact for date parts — and the `::date` / `::time`
 * projections of a datetime.
 */
export class TemporalPartNodes
{
    public static extract(expression: ExpressionNode, field: DatePartField): ExtractNode
    {
        return { kind: "extract", field, expression };
    }

    public static projectTo(expression: ExpressionNode, typeName: "date" | "time"): CastNode
    {
        return {
            kind: "cast",
            expression,
            targetType: { kind: "sql_type", typeName, schemaName: null, isUserDefined: false, isArray: false },
        };
    }
}
