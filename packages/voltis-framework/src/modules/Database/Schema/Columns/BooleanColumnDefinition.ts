import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** The boolean family. */
export class BooleanColumnDefinition<State extends ColumnState>
    extends ScalarColumnDefinition<State, "boolean", "boolean">
{
    public constructor(patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Boolean, "boolean", patch);
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): BooleanColumnDefinition<State>
    {
        return new BooleanColumnDefinition({ ...this.currentPatch(), ...patch });
    }
}
