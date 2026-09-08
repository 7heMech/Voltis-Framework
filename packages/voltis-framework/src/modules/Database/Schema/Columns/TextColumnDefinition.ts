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
    public readonly hasPatternOperators: boolean;
    public readonly allowedValues: readonly string[] | null;

    public constructor(sqlType: SqlType, options: TextColumnOptions, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Text, sqlType, patch);
        this.hasPatternOperators = options.hasPatternOperators;
        this.allowedValues = options.allowedValues;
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

        return this.retype(new TextColumnDefinition(
            this.sqlType,
            { hasPatternOperators: this.hasPatternOperators, allowedValues: values },
            this.currentPatch()
        ));
    }

    /**
     * Encrypt the column: values are encrypted through the Encryption
     * module before they are bound and decrypted when rows are read,
     * under a purpose bound to this column. The stored column is
     * `text` — the token. No comparison by value, no ordering, no
     * default, no key — see `EncryptedColumnDefinition`.
     */
    public encrypted(options: EncryptedColumnOptions = {}): EncryptedColumnDefinition<State>
    {
        if (this.allowedValues !== null)
        {
            throw new SchemaDefinitionError("oneOf() and encrypted() cannot combine — a check constraint over ciphertext checks nothing", { tableName: null, columnName: null });
        }

        return new EncryptedColumnDefinition({ plaintextKind: EncryptedPlaintextKind.Text, purpose: options.purpose ?? null }, this.currentPatch());
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): TextColumnDefinition<State, SqlType>
    {
        return new TextColumnDefinition(
            this.sqlType,
            { hasPatternOperators: this.hasPatternOperators, allowedValues: this.allowedValues },
            { ...this.currentPatch(), ...patch }
        );
    }
}
