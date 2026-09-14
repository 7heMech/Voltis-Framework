import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import { TemporalKind } from "@voltis/modules/Database/Schema/Types/TemporalKind";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** The four temporal SQL types the foundation pins to its datetime primitives. */
export type TemporalSqlType = "timestamptz" | "timestamp" | "date" | "time";

const TEMPORAL_KINDS: Readonly<Record<TemporalSqlType, TemporalKind>> = {
    timestamptz: TemporalKind.Instant,
    timestamp: TemporalKind.LocalDateTime,
    date: TemporalKind.LocalDate,
    time: TemporalKind.LocalTime,
};

/** The temporal family: the SQL type decides the primitive, and the primitive decides which parts the column exposes. */
export class TemporalColumnDefinition<State extends ColumnState, SqlType extends TemporalSqlType>
    extends ScalarColumnDefinition<State, "temporal", SqlType>
{
    public readonly temporalKind: TemporalKind;

    public constructor(sqlType: SqlType, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Temporal, sqlType, patch);
        this.temporalKind = TEMPORAL_KINDS[sqlType];
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): TemporalColumnDefinition<State, SqlType>
    {
        return new TemporalColumnDefinition(this.sqlType, { ...this.currentPatch(), ...patch });
    }
}
