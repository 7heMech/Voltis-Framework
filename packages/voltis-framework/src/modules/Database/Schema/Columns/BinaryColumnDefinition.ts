import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { ScalarColumnDefinition } from "#voltis/modules/Database/Schema/ScalarColumnDefinition";
import type { ColumnDefinitionPatch } from "#voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/** The `bytea` family: equality only. */
export class BinaryColumnDefinition<State extends ColumnState>
    extends ScalarColumnDefinition<State, "binary", "bytea">
{
    public constructor(patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Binary, "bytea", patch);
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): BinaryColumnDefinition<State>
    {
        return new BinaryColumnDefinition({ ...this.currentPatch(), ...patch });
    }
}
