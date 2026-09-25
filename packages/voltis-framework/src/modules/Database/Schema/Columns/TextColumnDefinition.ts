import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { EncryptedColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { EncryptedPlaintextKind } from "@voltis/modules/Database/Types/ColumnEncryption";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { EncryptedColumnOptions } from "@voltis/modules/Database/Schema/Types/EncryptedColumnOptions";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";

/** What distinguishes one text declaration from another beyond its SQL type. */
export type TextColumnOptions = {
    /** `false` for `uuid()` — a uuid is text with no pattern operators. */
    readonly hasPatternOperators: boolean;

    /** The `oneOf()` refinement, recorded for the migrations phase (a check constraint). */
    readonly allowedValues: readonly string[] | null;

    /** The `collate()` collation, recorded only; `null` leaves the column on the database's default collation. */
    readonly collation: string | null;

    /** The `varchar(n)` length, recorded only; `null` for an unbounded column, and always `null` outside `varchar`. */
    readonly maximumLength: number | null;
};

/**
 * The text family — `text`, `varchar`, `citext`, `uuid`. `oneOf()`
 * narrows the cell type to a literal union and binds values as
 * ordinary text: a type refinement for a text column, never the enum
 * story (an enum is its own type — `enumType()`).
 */
export class TextColumnDefinition<State extends ColumnState, SqlType extends string>
    extends ScalarColumnDefinition<State, "text", SqlType>
{
    private static readonly MAXIMUM_VARCHAR_LENGTH: number = 10_485_760;

    public readonly hasPatternOperators: boolean;
    public readonly allowedValues: readonly string[] | null;
    public readonly collation: string | null;
    public readonly maximumLength: number | null;

    public constructor(sqlType: SqlType, options: TextColumnOptions, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Text, sqlType, patch);
        this.hasPatternOperators = options.hasPatternOperators;
        this.allowedValues = options.allowedValues;
        this.collation = options.collation;
        this.maximumLength = TextColumnDefinition.requireMaximumLength(sqlType, options.maximumLength);
    }

    public oneOf<const Values extends readonly string[]>(values: Values): TextColumnDefinition<Override<State, { type: Values[number] }>, SqlType>
    {
        if (values.length === 0)
        {
            throw new SchemaDefinitionError("oneOf() needs at least one value", { tableName: null, columnName: null });
        }

        if (new Set(values).size !== values.length)
        {
            throw new SchemaDefinitionError("oneOf() values must be distinct", { tableName: null, columnName: null });
        }

        return this.retype(new TextColumnDefinition(this.sqlType, { ...this.options(), allowedValues: values }, this.currentPatch()));
    }

    /**
     * Records the collation the column compares and sorts under;
     * recorded only, nothing is emitted. A uuid is compared bytewise
     * and has no collation, so `uuid().collate(...)` is `never` and
     * throws at declaration.
     */
    public collate(collation: string): SqlType extends "uuid" ? never : this
    {
        if (this.sqlType === "uuid")
        {
            throw new SchemaDefinitionError(
                `collate() applies to text(), varchar() and citext() columns only — received a '${this.sqlType}' column`,
                { tableName: null, columnName: null }
            );
        }

        if (collation.length === 0 || collation.includes("\0"))
        {
            throw new SchemaDefinitionError("collate() takes a non-empty collation name without NUL characters", { tableName: null, columnName: null });
        }

        return this.retype(new TextColumnDefinition(this.sqlType, { ...this.options(), collation }, this.currentPatch()));
    }

    /**
     * Encrypt the column: values are encrypted through the Encryption
     * module before they are bound and decrypted when rows are read,
     * under a purpose bound to this column. The stored column is
     * `text` — the token — so a `varchar` length and a collation are
     * refused rather than carried. No comparison by value, no
     * ordering, no default, no key — see `EncryptedColumnDefinition`.
     */
    public encrypted(options: EncryptedColumnOptions = {}): EncryptedColumnDefinition<State>
    {
        if (this.allowedValues !== null)
        {
            throw new SchemaDefinitionError("oneOf() and encrypted() cannot combine — a check constraint over ciphertext checks nothing", { tableName: null, columnName: null });
        }

        if (this.collation !== null)
        {
            throw new SchemaDefinitionError("collate() and encrypted() cannot combine — ciphertext is random per write, so a collation over it orders nothing", { tableName: null, columnName: null });
        }

        if (this.maximumLength !== null)
        {
            throw new SchemaDefinitionError(
                `varchar(${this.maximumLength}) and encrypted() cannot combine — the stored column is text holding a token longer than any plaintext; declare text().encrypted() instead`,
                { tableName: null, columnName: null }
            );
        }

        return new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: options.purpose ?? null }, this.currentPatch());
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): TextColumnDefinition<State, SqlType>
    {
        return new TextColumnDefinition(this.sqlType, this.options(), { ...this.currentPatch(), ...patch });
    }

    private options(): TextColumnOptions
    {
        return {
            hasPatternOperators: this.hasPatternOperators,
            allowedValues: this.allowedValues,
            collation: this.collation,
            maximumLength: this.maximumLength,
        };
    }

    private static requireMaximumLength(sqlType: string, maximumLength: number | null): number | null
    {
        if (maximumLength === null)
        {
            return null;
        }

        if (sqlType !== "varchar")
        {
            throw new SchemaDefinitionError(`a length applies to varchar() only — received a '${sqlType}' column`, { tableName: null, columnName: null });
        }

        if (Number.isSafeInteger(maximumLength) === false || maximumLength < 1 || maximumLength > TextColumnDefinition.MAXIMUM_VARCHAR_LENGTH)
        {
            throw new SchemaDefinitionError(
                `varchar() takes a length between 1 and ${TextColumnDefinition.MAXIMUM_VARCHAR_LENGTH} — received ${String(maximumLength)}`,
                { tableName: null, columnName: null }
            );
        }

        return maximumLength;
    }
}
