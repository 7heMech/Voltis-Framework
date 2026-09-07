import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** The jsonb family (`json` rides it too): the declared shape is the truth, per the typed-lens principle. */
export class JsonColumnDefinition<State extends ColumnState, SqlType extends "jsonb" | "json">
    extends ScalarColumnDefinition<State, "jsonb", SqlType>
{
    public constructor(sqlType: SqlType, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Jsonb, sqlType, patch);
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): JsonColumnDefinition<State, SqlType>
    {
        return new JsonColumnDefinition(this.sqlType, { ...this.currentPatch(), ...patch });
    }
}
