import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** The full-text family: `matches()`; the text form is never meant to be read. */
export class TsVectorColumnDefinition<State extends ColumnState>
    extends ScalarColumnDefinition<State, "fulltext", "tsvector">
{
    public constructor(patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Fulltext, "tsvector", patch);
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): TsVectorColumnDefinition<State>
    {
        return new TsVectorColumnDefinition({ ...this.currentPatch(), ...patch });
    }
}
