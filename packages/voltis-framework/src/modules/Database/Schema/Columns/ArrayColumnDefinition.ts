import { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** The array family over an element declaration (one dimension); the SQL type is the element's with `[]`. */
export class ArrayColumnDefinition<State extends ColumnState>
    extends ColumnDefinition<State, "array", string>
{
    public constructor(
        public readonly elementDefinition: ColumnDefinition<ColumnState, ColumnFamily, string>,
        patch: ColumnDefinitionPatch = {}
    )
    {
        super(ColumnFamily.Array, `${elementDefinition.sqlType}[]`, patch);
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): ArrayColumnDefinition<State>
    {
        return new ArrayColumnDefinition(this.elementDefinition, { ...this.currentPatch(), ...patch });
    }
}
