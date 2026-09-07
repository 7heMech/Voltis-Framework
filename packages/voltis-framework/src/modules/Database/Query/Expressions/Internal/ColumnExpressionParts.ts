import type { AnyExpression } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnIdentity } from "@voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";

/**
 * The expression parts every column class is built from: a `column`
 * node referencing its table alias, and the family and decode the
 * cell reads with — from a declaration for a table's column, from the
 * expression that produced it for a named query's.
 */
export class ColumnExpressionParts
{
    public static build(
        identity: ColumnIdentity<string, string>,
        definition: ColumnDefinition<ColumnState, ColumnFamily, string>
    ): ExpressionParts
    {
        return ColumnExpressionParts.over(identity, definition.family, definition.declaredDecode);
    }

    public static derive(identity: ColumnIdentity<string, string>, source: AnyExpression): ExpressionParts
    {
        return ColumnExpressionParts.over(identity, source.family, source.decode);
    }

    private static over(
        identity: ColumnIdentity<string, string>,
        family: ExpressionParts["family"],
        decode: ExpressionParts["decode"]
    ): ExpressionParts
    {
        return {
            node: { kind: "column", table: identity.tableAlias, column: identity.columnName, property: identity.propertyName },
            referencedAliases: [identity.tableAlias],
            family,
            decode,
            isNeverNull: false,
            defaultKey: null,
        };
    }
}
