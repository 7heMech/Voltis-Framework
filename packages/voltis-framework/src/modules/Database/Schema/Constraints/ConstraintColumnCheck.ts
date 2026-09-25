import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * The checks every plain-column position of the constraint helpers
 * shares — `unique(...)`, `include(...)`, `foreignKey(...)`: the item
 * is a column reference whose node is a plain column, not a computed
 * expression, it is not encrypted, and no column is named twice in
 * one list. Ownership is the resolver's, once the table is known.
 */
export class ConstraintColumnCheck
{
    public static requirePlainColumns(columns: readonly unknown[], verb: string, encryptedRefusal: string): readonly ColumnNode[]
    {
        if (columns.length === 0)
        {
            throw new SchemaDefinitionError(`${verb} needs at least one column`, { tableName: null, columnName: null });
        }

        const nodes = columns.map((column) => ConstraintColumnCheck.requirePlainColumn(column, verb, encryptedRefusal));

        ConstraintColumnCheck.requireDistinctColumns(nodes, verb);

        return nodes;
    }

    public static requirePlainColumn(column: unknown, verb: string, encryptedRefusal: string): ColumnNode
    {
        if ((column instanceof Expression) === false)
        {
            throw new SchemaDefinitionError(
                `${verb} takes plain columns — received ${ConstraintColumnCheck.describeNonColumn(column)}`,
                { tableName: null, columnName: null }
            );
        }

        if (column.node.kind !== "column")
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

    /**
     * A column listed twice in one constraint is a declaration the
     * server would refuse at DDL time, so it is refused here, where
     * the duplicate is named.
     */
    private static requireDistinctColumns(nodes: readonly ColumnNode[], verb: string): void
    {
        const seenColumns = new Set<string>();

        for (const node of nodes)
        {
            const columnKey = `${node.table}.${node.property}`;

            if (seenColumns.has(columnKey))
            {
                throw new SchemaDefinitionError(
                    `${verb} names the column '${node.property}' twice — list each column once`,
                    { tableName: null, columnName: null }
                );
            }

            seenColumns.add(columnKey);
        }
    }

    private static describeNonColumn(value: unknown): string
    {
        if (value === null)
        {
            return "null";
        }

        if (value === undefined)
        {
            return "undefined";
        }

        return typeof value === "object" ? "an object" : `a ${typeof value}`;
    }
}
