import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { TemporalKind } from "@voltis/modules/Database/Schema/Types/TemporalKind";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** The four temporal SQL types the foundation pins to its datetime primitives. */
export type TemporalSqlType = "timestamptz" | "timestamp" | "date" | "time";

/** What distinguishes one temporal declaration from another beyond its SQL type. */
export type TemporalColumnOptions = {
    /**
     * Fractional-seconds precision (`timestamptz(3)`), 0 to 6, recorded
     * only; `null` when none was declared. A `date` has no fractional
     * seconds and takes none.
     */
    readonly precision: number | null;
};

const TEMPORAL_KINDS: Readonly<Record<TemporalSqlType, TemporalKind>> = {
    timestamptz: TemporalKind.Instant,
    timestamp: TemporalKind.LocalDateTime,
    date: TemporalKind.LocalDate,
    time: TemporalKind.LocalTime,
};

/**
 * The temporal family: the SQL type decides the primitive, and the
 * primitive decides which parts the column exposes.
 */
export class TemporalColumnDefinition<State extends ColumnState, SqlType extends TemporalSqlType>
    extends ScalarColumnDefinition<State, "temporal", SqlType>
{
    private static readonly MAXIMUM_PRECISION: number = 6;

    public readonly temporalKind: TemporalKind;
    public readonly precision: number | null;

    public constructor(sqlType: SqlType, options: TemporalColumnOptions, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Temporal, sqlType, patch);
        this.temporalKind = TEMPORAL_KINDS[sqlType];
        this.precision = TemporalColumnDefinition.requirePrecision(sqlType, options.precision);
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): TemporalColumnDefinition<State, SqlType>
    {
        return new TemporalColumnDefinition(this.sqlType, { precision: this.precision }, { ...this.currentPatch(), ...patch });
    }

    private static requirePrecision(sqlType: TemporalSqlType, precision: number | null): number | null
    {
        if (precision === null)
        {
            return null;
        }

        if (sqlType === "date")
        {
            throw new SchemaDefinitionError("date() takes no precision — a calendar date has no fractional seconds", { tableName: null, columnName: null });
        }

        if (Number.isSafeInteger(precision) === false || precision < 0 || precision > TemporalColumnDefinition.MAXIMUM_PRECISION)
        {
            throw new SchemaDefinitionError(
                `${sqlType}() takes a fractional-seconds precision between 0 and ${TemporalColumnDefinition.MAXIMUM_PRECISION} — received ${String(precision)}`,
                { tableName: null, columnName: null }
            );
        }

        return precision;
    }
}
