import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";

/**
 * What `table.$except(...columns)` returns: every column of the table
 * except the listed ones, in declaration order — `select()` and
 * `returning()` expand it exactly like a table reference. The
 * phantom `$definitions` is the table's with the excluded keys
 * omitted; `$columnSet` is the marker the selection machinery keys on.
 */
export class ColumnSet<Alias extends string, Definitions extends ColumnDefinitions>
{
    public declare readonly $definitions: Definitions;
    public declare readonly $columnSet: true;

    public constructor(
        public readonly $alias: Alias,
        public readonly $columns: readonly ColumnExpression[]
    )
    {
    }
}
