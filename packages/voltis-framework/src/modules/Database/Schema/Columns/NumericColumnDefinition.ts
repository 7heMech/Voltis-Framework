import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { IdentityGeneration } from "@voltis/modules/Database/Types/IdentityGeneration";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { IdentityColumnOptions } from "@voltis/modules/Database/Schema/Types/IdentityColumnOptions";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";
import type { WithState } from "@voltis/modules/Database/Schema/Types/WithState";

/**
 * The numeric family — `smallint`, `integer`, `serial`, `real`,
 * `doublePrecision`; `numeric` and the int8 pair subclass it for their
 * own facts.
 */
export class NumericColumnDefinition<State extends ColumnState, SqlType extends string>
    extends ScalarColumnDefinition<State, "numeric", SqlType>
{
    private static readonly IDENTITY_SQL_TYPES: ReadonlySet<string> = new Set(["int2", "int4", "int8"]);
    private static readonly IDENTITY_GENERATIONS: ReadonlySet<string> = new Set(Object.values(IdentityGeneration));

    public constructor(sqlType: SqlType, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Numeric, sqlType, patch);
    }

    /**
     * `GENERATED … AS IDENTITY`: the column's own sequence fills it,
     * and it is not-null. Generated ALWAYS — what a bare `identity()`
     * declares — removes the key from the insert and update shapes,
     * and every write refuses it at build time; BY DEFAULT keeps the
     * key optional in an insert, like `serial()`. The overloads are
     * keyed on the literal, so only a literal `'by default'` reaches
     * the optional-key shape. Only the integer types take an identity:
     * elsewhere the result is `never` and the call throws. Recorded
     * only.
     */
    public identity(): SqlType extends "int2" | "int4" | "int8"
        ? WithState<this, Override<State, { generated: true; nullable: false }>>
        : never;
    public identity(options: { readonly generation: "always" }): SqlType extends "int2" | "int4" | "int8"
        ? WithState<this, Override<State, { generated: true; nullable: false }>>
        : never;
    public identity(options: { readonly generation: "by default" }): SqlType extends "int2" | "int4" | "int8"
        ? WithState<this, Override<State, { hasDefault: true; nullable: false }>>
        : never;
    public identity(options: IdentityColumnOptions = {}): unknown
    {
        if (NumericColumnDefinition.IDENTITY_SQL_TYPES.has(this.sqlType) === false)
        {
            throw new SchemaDefinitionError(
                `identity() applies to smallint(), integer() and bigint() columns only — received a '${this.sqlType}' column`,
                { tableName: null, columnName: null }
            );
        }

        const generation = options.generation === undefined ? IdentityGeneration.Always : options.generation;

        if (NumericColumnDefinition.IDENTITY_GENERATIONS.has(generation) === false)
        {
            throw new SchemaDefinitionError(
                `identity() takes generation 'always' or 'by default' — received '${String(generation)}'`,
                { tableName: null, columnName: null }
            );
        }

        if (this.identityGeneration !== null)
        {
            throw new SchemaDefinitionError("identity() is declared twice — a column has one identity", { tableName: null, columnName: null });
        }

        if (this.generation !== null)
        {
            throw new SchemaDefinitionError(
                "a column cannot be both an identity and generated — drop one of identity() and generatedAs()",
                { tableName: null, columnName: null }
            );
        }

        if (this.defaultValue !== null)
        {
            throw new SchemaDefinitionError(
                "an identity column cannot carry a default — its sequence is the default; drop default()",
                { tableName: null, columnName: null }
            );
        }

        return this.retype(this.cloneWith({ identityGeneration: generation, isNullable: false }));
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): NumericColumnDefinition<State, SqlType>
    {
        return new NumericColumnDefinition(this.sqlType, { ...this.currentPatch(), ...patch });
    }
}
