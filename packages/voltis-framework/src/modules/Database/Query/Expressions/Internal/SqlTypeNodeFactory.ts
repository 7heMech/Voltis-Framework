import { ArrayColumnDefinition } from "@voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { SqlTypeNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * The SQL type node a column declaration stands for — what `cast()`
 * casts to and what a `VALUES` source casts every cell to: an enum by
 * its schema-qualified type name (user-defined, so the grammar quotes
 * it), an array as its element's type under the array marker, and
 * anything else by the declaration's SQL type name.
 */
export class SqlTypeNodeFactory
{
    public static forDefinition(definition: ColumnDefinition<ColumnState, ColumnFamily, string>): SqlTypeNode
    {
        if (definition instanceof ArrayColumnDefinition)
        {
            return { ...SqlTypeNodeFactory.forDefinition(definition.elementDefinition), isArray: true };
        }

        if (definition instanceof EnumColumnDefinition)
        {
            return {
                kind: "sql_type",
                typeName: definition.enumType.typeName,
                schemaName: definition.enumType.schemaName,
                isUserDefined: true,
                isArray: false,
            };
        }

        return { kind: "sql_type", typeName: definition.sqlType, schemaName: null, isUserDefined: false, isArray: false };
    }
}
