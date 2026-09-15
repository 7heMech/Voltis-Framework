import { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ForeignKeyAction } from "@voltis/modules/Database/Types/ForeignKeyAction";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefault } from "@voltis/modules/Database/Schema/Types/ColumnDefault";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnReferenceFacts } from "@voltis/modules/Database/Schema/Types/ColumnReferenceFacts";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";
import type { ReferenceOptions } from "@voltis/modules/Database/Schema/Types/ReferenceOptions";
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
 * are the same declaration. The fact modifiers (`references`,
 * `unique`, `index`, `comment`) rewrite no phantom and return the
 * receiver's own type.
 */
export abstract class ColumnDefinition<State extends ColumnState, Family extends ColumnFamily, SqlType extends string>
{
    private static readonly FOREIGN_KEY_ACTIONS: ReadonlySet<string> = new Set(Object.values(ForeignKeyAction));
    private static readonly CONSTRAINT_DEFERRABILITIES: ReadonlySet<string> = new Set(Object.values(ConstraintDeferrability));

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

    /** The `.references(...)` facts; `null` when the column references nothing. */
    public readonly reference: ColumnReferenceFacts | null;

    /** A unique constraint over this one column, declared through `.unique()`. */
    public readonly isUnique: boolean;

    /** A btree index over this one column, declared through `.index()`. */
    public readonly isIndexed: boolean;

    /** The column comment, or `null` when none is declared. */
    public readonly commentText: string | null;
    public readonly declaredDecode: DeclaredDecode;

    protected constructor(family: Family, sqlType: SqlType, patch: ColumnDefinitionPatch)
    {
        this.family = family;
        this.sqlType = sqlType;
        this.columnName = patch.columnName ?? null;
        this.isNullable = patch.isNullable ?? false;
        this.defaultValue = patch.defaultValue ?? null;
        this.isPrimary = patch.isPrimary ?? false;
        this.reference = patch.reference ?? null;
        this.isUnique = patch.isUnique ?? false;
        this.isIndexed = patch.isIndexed ?? false;
        this.commentText = patch.commentText ?? null;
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

    /**
     * Records a foreign key to another table's column, with its
     * referential actions and deferrability. The target is a thunk,
     * stored uncalled, so two tables that reference each other declare
     * cleanly in either order. Recorded only: no join is inferred from
     * it and nothing is checked against the database.
     */
    public references(target: ReferencesThunk, options: ReferenceOptions = {}): this
    {
        return this.retype(this.cloneWith({ reference: ColumnDefinition.resolveReference(target, options) }));
    }

    /** Records a unique constraint over this one column; recorded only, nothing is created. */
    public unique(): this
    {
        return this.retype(this.cloneWith({ isUnique: true }));
    }

    /** Records a btree index over this one column; recorded only, nothing is created. */
    public index(): this
    {
        return this.retype(this.cloneWith({ isIndexed: true }));
    }

    /** Records the column's comment; recorded only, nothing is emitted. */
    public comment(text: string): this
    {
        if (text.length === 0 || text.includes("\0"))
        {
            throw new SchemaDefinitionError("comment() takes a non-empty comment without NUL characters", { tableName: null, columnName: null });
        }

        return this.retype(this.cloneWith({ commentText: text }));
    }

    protected abstract cloneWith(patch: ColumnDefinitionPatch): ColumnDefinition<State, Family, SqlType>;

    protected currentPatch(): ColumnDefinitionPatch
    {
        return {
            columnName: this.columnName,
            isNullable: this.isNullable,
            defaultValue: this.defaultValue,
            isPrimary: this.isPrimary,
            reference: this.reference,
            isUnique: this.isUnique,
            isIndexed: this.isIndexed,
            commentText: this.commentText,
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
     * same runtime fields, and only the declaration's phantom state or
     * its declared class changes — a state modifier rewrites the state
     * over the receiver's family class, a family modifier lifts the
     * class, a fact modifier keeps the receiver's own type — so the
     * cast is of a phantom, never of a value.
     */
    protected retype<Retyped>(definition: ColumnDefinition<ColumnState, ColumnFamily, string>): Retyped
    {
        return definition as unknown as Retyped;
    }

    private static resolveReference(target: ReferencesThunk, options: ReferenceOptions): ColumnReferenceFacts
    {
        return {
            target,
            onDelete: ColumnDefinition.requireForeignKeyAction(options.onDelete),
            onUpdate: ColumnDefinition.requireForeignKeyAction(options.onUpdate),
            deferrable: ColumnDefinition.requireConstraintDeferrability(options.deferrable),
        };
    }

    /** An omitted action records `null` — the server's `NO ACTION`; a value forced past the types is refused. */
    private static requireForeignKeyAction(action: ForeignKeyAction | undefined): ForeignKeyAction | null
    {
        if (action === undefined)
        {
            return null;
        }

        if (ColumnDefinition.FOREIGN_KEY_ACTIONS.has(action) === false)
        {
            throw new SchemaDefinitionError(
                `references() takes onDelete and onUpdate of 'cascade', 'restrict', 'set null', 'set default' or 'no action' — received '${String(action)}'`,
                { tableName: null, columnName: null }
            );
        }

        return action;
    }

    /** An omitted deferrability records `null` — not deferrable, the server default; a value forced past the types is refused. */
    private static requireConstraintDeferrability(deferrability: ConstraintDeferrability | undefined): ConstraintDeferrability | null
    {
        if (deferrability === undefined)
        {
            return null;
        }

        if (ColumnDefinition.CONSTRAINT_DEFERRABILITIES.has(deferrability) === false)
        {
            throw new SchemaDefinitionError(
                `references() takes deferrable of 'initially immediate' or 'initially deferred' — received '${String(deferrability)}'`,
                { tableName: null, columnName: null }
            );
        }

        return deferrability;
    }
}
