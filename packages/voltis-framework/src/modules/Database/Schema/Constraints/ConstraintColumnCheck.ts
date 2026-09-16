import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * The checks every plain-column position of the constraint helpers
 * shares — `unique(...)`, `include(...)`, `foreignKey(...)`: the item
 * is a column reference whose node is a plain column, not a computed
 * expression, and it is not encrypted. Ownership is the resolver's,
 * once the table is known.
 */
export class ConstraintColumnCheck
{
    public static requirePlainColumns(columns: readonly unknown[], verb: string, encryptedRefusal: string): readonly ColumnNode[]
    {
        if (columns.length === 0)
        {
            throw new SchemaDefinitionError(`${verb} needs at least one column`, { tableName: null, columnName: null });
        }

        return columns.map((column) => ConstraintColumnCheck.requirePlainColumn(column, verb, encryptedRefusal));
    }

    public static requirePlainColumn(column: unknown, verb: string, encryptedRefusal: string): ColumnNode
    {
        if ((column instanceof Expression) === false || column.node.kind !== "column")
        {
            throw new SchemaDefinitionError(`${verb} takes plain columns — received an expression`, { tableName: null, columnName: null });
        }

        if (column.family === ColumnFamily.Encrypted)
        {
            throw new SchemaDefinitionError(
                `${verb} cannot include the encrypted column '${column.node.property}' — ${encryptedRefusal}`,
                { tableName: null, columnName: null }
            );
        }

        return column.node;
    }
}
