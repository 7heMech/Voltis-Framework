import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefault } from "@voltis/modules/Database/Schema/Types/ColumnDefault";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";
import type { ReferencesThunk } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { WithState } from "@voltis/modules/Database/Schema/Types/WithState";

/**
 * A column declaration — immutable: every modifier clones through the
 * subclass's `cloneWith` and returns the clone. The phantom `$state`
 * is rewritten one field at a time by the modifiers' return types
 * (`Override`); at runtime the clone carries the same fields, so the
 * re-typing is a cast of a phantom, never of a value, and it lives in
 * ONE place (`retype`).
 *
 * The family-specific modifiers (`oneOf`, `asNumber`, `enumType`'s
 * default check) sit on the family classes; the shared modifiers
 * return the receiver's own class over the new state (`WithState`),
 * so family and shared modifiers chain in either order —
 * `text().oneOf([...]).nullable()` and `text().nullable().oneOf([...])`
 * are the same declaration.
 */
export abstract class ColumnDefinition<State extends ColumnState, Family extends ColumnFamily, SqlType extends string>
{
    public declare readonly $state: State;
    public declare readonly $family: Family;
    public declare readonly $sqlType: SqlType;

    public readonly family: Family;
    public readonly sqlType: SqlType;

    /** The per-column name override; `null` lets the table's naming rule decide. */
    public readonly columnName: string | null;
    public readonly isNullable: boolean;
    public readonly defaultValue: ColumnDefault | null;
    public readonly isPrimary: boolean;
    public readonly referencedColumn: ReferencesThunk | null;
    public readonly declaredDecode: DeclaredDecode;

    protected constructor(family: Family, sqlType: SqlType, patch: ColumnDefinitionPatch)
    {
        this.family = family;
        this.sqlType = sqlType;
        this.columnName = patch.columnName ?? null;
        this.isNullable = patch.isNullable ?? false;
        this.defaultValue = patch.defaultValue ?? null;
        this.isPrimary = patch.isPrimary ?? false;
        this.referencedColumn = patch.referencedColumn ?? null;
        this.declaredDecode = patch.declaredDecode ?? DeclaredDecode.None;
    }

    /**
     * The cell type gains `| null`; the insert shape makes the key
     * optional. Refused after `primaryKey()` — a primary key is never null,
     * so the result type is `never` and the call throws at declaration.
     */
    public nullable(): State["primary"] extends true
        ? never
        : WithState<this, Override<State, { nullable: true }>>
    {
        if (this.isPrimary)
        {
            throw new SchemaDefinitionError(
                "a primary key column cannot be nullable — primaryKey() implies not-null, so drop the nullable() modifier",
                { tableName: null, columnName: null }
            );
        }

        return this.retype(this.cloneWith({ isNullable: true }));
    }

    /**
     * Recorded for the migrations phase and NOT applied client-side —
     * the database applies its own default when the column is omitted,
     * the only honest behaviour. The insert shape makes the key
     * optional.
     */
    public default(
        value: State["type"] | Expression<State["type"], never, boolean>
    ): WithState<this, Override<State, { hasDefault: true }>>
    {
        // The phantom cell type is a member of the value domain by
        // construction — the same widening the expression layer's bind
        // boundary performs.
        const defaultValue: ColumnDefault = value instanceof Expression
            ? { kind: "expression", expression: value.node }
            : { kind: "value", value: value as DatabaseValue };

        return this.retype(this.cloneWith({ defaultValue }));
    }

    /** Records the primary key and implies not-null. */
    public primaryKey(): WithState<this, Override<State, { primary: true; nullable: false }>>
    {
        return this.retype(this.cloneWith({ isPrimary: true, isNullable: false }));
    }

    /** Recorded only in this phase — a thunk, so mutually referencing tables declare cleanly. */
    public references(target: ReferencesThunk): ColumnDefinition<State, Family, SqlType>
    {
        return this.cloneWith({ referencedColumn: target });
    }

    protected abstract cloneWith(patch: ColumnDefinitionPatch): ColumnDefinition<State, Family, SqlType>;

    protected currentPatch(): ColumnDefinitionPatch
    {
        return {
            columnName: this.columnName,
            isNullable: this.isNullable,
            defaultValue: this.defaultValue,
            isPrimary: this.isPrimary,
            referencedColumn: this.referencedColumn,
            declaredDecode: this.declaredDecode,
        };
    }

    /** A declared decode is an int8 affair; every other SQL type either needs none or would lose precision. */
    protected declareDecode(decode: DeclaredDecode): ColumnDefinition<State, Family, SqlType>
    {
        if (this.sqlType !== "int8" && this.sqlType !== "bigserial")
        {
            throw new SchemaDefinitionError(
                `a declared decode applies to bigint() and bigserial() only — received a '${this.sqlType}' column`,
                { tableName: null, columnName: null }
            );
        }

        return this.cloneWith({ declaredDecode: decode });
    }

    /**
     * The ONE phantom re-typing site: a modifier's clone carries the
     * same runtime fields, and only the declaration's phantom state (or
     * its class, for a family modifier) changes — so the cast is of a
     * phantom, never of a value.
     */
    protected retype<Retyped>(definition: ColumnDefinition<ColumnState, ColumnFamily, string>): Retyped
    {
        return definition as unknown as Retyped;
    }
}
