import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** The numeric family — `smallint`, `integer`, `serial`, `real`, `doublePrecision`, `numeric`; the int8 pair subclasses it for the declared decodes. */
export class NumericColumnDefinition<State extends ColumnState, SqlType extends string>
    extends ScalarColumnDefinition<State, "numeric", SqlType>
{
    public constructor(sqlType: SqlType, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Numeric, sqlType, patch);
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): NumericColumnDefinition<State, SqlType>
    {
        return new NumericColumnDefinition(this.sqlType, { ...this.currentPatch(), ...patch });
    }
}
