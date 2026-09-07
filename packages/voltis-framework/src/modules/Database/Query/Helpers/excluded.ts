import { ExcludedReference } from "@voltis/modules/Database/Query/Expressions/ExcludedReference";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";

/** `excluded.column` inside an `on conflict … do update` arm — the row that was proposed for insertion. */
export function excluded<Column extends ColumnExpression>(column: Column): ExcludedReference<Column["$type"]>
{
    return new ExcludedReference(column);
}
