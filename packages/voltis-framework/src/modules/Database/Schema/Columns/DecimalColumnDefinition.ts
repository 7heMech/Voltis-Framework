import { NumericColumnDefinition } from "#voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinitionPatch } from "#voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/**
 * What distinguishes one `numeric` declaration from another: its
 * precision and scale, both `null` for an unconstrained `numeric`.
 */
export type DecimalColumnOptions = {
    /** Total significant digits, 1 to 1000; `null` for an unconstrained `numeric`. */
    readonly precision: number | null;

    /**
     * Digits after the decimal point, -1000 to 1000; `numeric(p)` records 0,
     * which is what Postgres means by it. `null` only beside a null
     * precision.
     */
    readonly scale: number | null;
};

/**
 * `numeric()`: arbitrary precision, arriving as a string (the pinned
 * contract). The one numeric SQL type with facts of its own —
 * precision and scale, recorded only — so it subclasses the family
 * and clones into its own class, or the first modifier would hand back
 * a plain numeric declaration and the facts would vanish.
 */
export class DecimalColumnDefinition<State extends ColumnState> extends NumericColumnDefinition<State, "numeric">
{
    private static readonly MAXIMUM_PRECISION: number = 1000;
    private static readonly MAXIMUM_SCALE_MAGNITUDE: number = 1000;

    public readonly precision: number | null;
    public readonly scale: number | null;

    public constructor(options: DecimalColumnOptions, patch: ColumnDefinitionPatch = {})
    {
        super("numeric", patch);

        const facts = DecimalColumnDefinition.requireFacts(options);
        this.precision = facts.precision;
        this.scale = facts.scale;
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): DecimalColumnDefinition<State>
    {
        return new DecimalColumnDefinition({ precision: this.precision, scale: this.scale }, { ...this.currentPatch(), ...patch });
    }

    /**
     * Both facts or neither: a scale means nothing without a precision, and
     * a precision alone is `numeric(p)`, which the helper records as scale
     * 0.
     */
    private static requireFacts(options: DecimalColumnOptions): DecimalColumnOptions
    {
        if (options.precision === null && options.scale === null)
        {
            return { precision: null, scale: null };
        }

        if (options.precision === null || options.scale === null)
        {
            throw new SchemaDefinitionError(
                "numeric() takes a precision and a scale together — declare numeric(precision, scale), or numeric(precision) for a scale of 0",
                { tableName: null, columnName: null }
            );
        }

        if (Number.isSafeInteger(options.precision) === false || options.precision < 1 || options.precision > DecimalColumnDefinition.MAXIMUM_PRECISION)
        {
            throw new SchemaDefinitionError(
                `numeric() takes a precision between 1 and ${DecimalColumnDefinition.MAXIMUM_PRECISION} — received ${String(options.precision)}`,
                { tableName: null, columnName: null }
            );
        }

        if (Number.isSafeInteger(options.scale) === false || Math.abs(options.scale) > DecimalColumnDefinition.MAXIMUM_SCALE_MAGNITUDE)
        {
            throw new SchemaDefinitionError(
                `numeric() takes a scale between -${DecimalColumnDefinition.MAXIMUM_SCALE_MAGNITUDE} and ${DecimalColumnDefinition.MAXIMUM_SCALE_MAGNITUDE} — received ${String(options.scale)}`,
                { tableName: null, columnName: null }
            );
        }

        return { precision: options.precision, scale: options.scale };
    }
}
