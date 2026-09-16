import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ReferencedColumnIdentity } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { ReferentialActionFacts } from "@voltis/modules/Database/Schema/Types/ReferentialActionFacts";

/**
 * A `foreignKey(...).references(() => [...])` target: one referenced
 * column per referencing column, in order — a thunk, so mutually
 * referencing tables declare cleanly.
 */
export type ForeignKeyTargetThunk = () => readonly ReferencedColumnIdentity[];

/**
 * A composite foreign key declaration — what
 * `foreignKey(...).references(...)` returns and the `foreignKeys`
 * callback of `table()` hands back. A single-column key is
 * `.references()` on the column. Immutable; records the column nodes,
 * the target thunk uncalled, and the actions. Recorded only.
 */
export class ForeignKeyDefinition
{
    public constructor(
        public readonly columns: readonly ColumnNode[],
        public readonly target: ForeignKeyTargetThunk,
        public readonly actions: ReferentialActionFacts,
        public readonly explicitName: string | null
    )
    {
    }

    public name(name: string): ForeignKeyDefinition
    {
        if (name.length === 0 || name.includes("\0"))
        {
            throw new SchemaDefinitionError("name() takes a non-empty identifier without NUL characters", { tableName: null, columnName: null });
        }

        return new ForeignKeyDefinition(this.columns, this.target, this.actions, name);
    }
}
