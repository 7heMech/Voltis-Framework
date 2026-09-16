import { ConstraintColumnCheck } from "@voltis/modules/Database/Schema/Constraints/ConstraintColumnCheck";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ConstraintColumnReference } from "@voltis/modules/Database/Schema/Types/ConstraintColumnReference";

/**
 * A unique constraint declaration — what `unique(...)` returns and the
 * `uniques` callback of `table()` hands back. Immutable; records the
 * column nodes only. `nullsNotDistinct()` makes two nulls collide, as
 * `UNIQUE NULLS NOT DISTINCT` does. Recorded only.
 */
export class UniqueConstraintDefinition
{
    private constructor(
        public readonly columns: readonly ColumnNode[],
        public readonly nullsAreNotDistinct: boolean,
        public readonly explicitName: string | null
    )
    {
    }

    public static over(columns: readonly ConstraintColumnReference[]): UniqueConstraintDefinition
    {
        const nodes = ConstraintColumnCheck.requirePlainColumns(
            columns,
            "unique()",
            "ciphertext is random per write, so a unique constraint over it constrains nothing"
        );

        return new UniqueConstraintDefinition(nodes, false, null);
    }

    public nullsNotDistinct(): UniqueConstraintDefinition
    {
        return new UniqueConstraintDefinition(this.columns, true, this.explicitName);
    }

    public name(name: string): UniqueConstraintDefinition
    {
        if (name.length === 0 || name.includes("\0"))
        {
            throw new SchemaDefinitionError("name() takes a non-empty identifier without NUL characters", { tableName: null, columnName: null });
        }

        return new UniqueConstraintDefinition(this.columns, this.nullsAreNotDistinct, name);
    }
}
