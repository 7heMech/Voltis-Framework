import { ConstraintColumnCheck } from "#voltis/modules/Database/Schema/Constraints/ConstraintColumnCheck";
import { ForeignKeyDefinition } from "#voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import { ReferentialActions } from "#voltis/modules/Database/Schema/Constraints/ReferentialActions";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ConstraintColumnReference } from "#voltis/modules/Database/Schema/Types/ConstraintColumnReference";
import type { ForeignKeyTargetThunk } from "#voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import type { ReferenceOptions } from "#voltis/modules/Database/Schema/Types/ReferenceOptions";

/**
 * What `foreignKey(...columns)` returns: the referencing columns,
 * waiting for `.references(() => [...], options)` to name the
 * referenced ones. A step handed to the `foreignKeys` callback without
 * its `references()` is refused by the table, so a half-declared key
 * never records silently.
 */
export class ForeignKeyColumnsStep
{
    private constructor(public readonly columns: readonly ColumnNode[])
    {
    }

    public static over(columns: readonly ConstraintColumnReference[]): ForeignKeyColumnsStep
    {
        const nodes = ConstraintColumnCheck.requirePlainColumns(
            columns,
            "foreignKey()",
            "ciphertext is random per write, so a foreign key over it matches nothing"
        );

        return new ForeignKeyColumnsStep(nodes);
    }

    public references(target: ForeignKeyTargetThunk, options: ReferenceOptions = {}): ForeignKeyDefinition
    {
        if (typeof target !== "function")
        {
            throw new SchemaDefinitionError(
                `references() takes a thunk returning the referenced columns — received ${target === null ? "null" : typeof target}`,
                { tableName: null, columnName: null }
            );
        }

        return new ForeignKeyDefinition(this.columns, target, ReferentialActions.resolve(options), null);
    }
}
