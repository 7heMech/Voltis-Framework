import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";

/**
 * `excluded.column` inside an `on conflict … do update` arm — the row
 * that was proposed for insertion. Scope-local, so it references no
 * table alias; the grammar's scope stack admits it only inside that
 * arm.
 */
export class ExcludedReference<Type> extends Expression<Type, never>
{
    public constructor(column: ColumnExpression)
    {
        if (column.node.kind !== "column")
        {
            throw new QueryBuildError("excluded() takes a column reference");
        }

        super({
            node: { kind: "excluded", column: column.node.column },
            referencedAliases: [],
            family: column.family,
            decode: column.decode,
            isNeverNull: false,
            defaultKey: null,
        });
    }
}
