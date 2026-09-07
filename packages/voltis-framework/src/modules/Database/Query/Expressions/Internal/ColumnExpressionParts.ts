import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnIdentity } from "@voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";

/** The expression parts every column class is built from: a `column` node referencing its table alias, and the declaration's decode. */
export class ColumnExpressionParts
{
    public static build(
        identity: ColumnIdentity<string, string>,
        definition: ColumnDefinition<ColumnState, ColumnFamily, string>
    ): ExpressionParts
    {
        return {
            node: { kind: "column", table: identity.tableAlias, column: identity.columnName, property: identity.propertyName },
            referencedAliases: [identity.tableAlias],
            family: definition.family,
            decode: definition.declaredDecode,
            isNeverNull: false,
            defaultKey: null,
        };
    }
}
