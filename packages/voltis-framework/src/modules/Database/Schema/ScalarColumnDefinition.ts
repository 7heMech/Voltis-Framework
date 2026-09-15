import { ArrayColumnDefinition } from "@voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/**
 * Every family but the array family itself: `.array()` lifts the
 * declaration into the array family over this element type. It lives
 * here rather than on the base because the base module must never
 * import a module that extends it — an ESM load-order failure, not a
 * type error.
 */
export abstract class ScalarColumnDefinition<State extends ColumnState, Family extends ColumnFamily, SqlType extends string>
    extends ColumnDefinition<State, Family, SqlType>
{
    /**
     * The element types whose ARRAY reads back as the type this
     * declaration promises — an allow-list, because the driver parses
     * an array cell through its own registry, which covers the
     * BUILT-IN array types alone. Outside the set a cell arrives as
     * something other than its declared type and nothing says so: a
     * per-database type (an enum, `citext`, a vector) arrives as the
     * raw array literal, `numeric[]` arrives through a FLOAT parser
     * and loses exactly the precision the scalar pin exists to keep,
     * and `serial` names a type no database holds. Declaring one is
     * therefore refused rather than accepted and read back wrong.
     *
     * TODO(VOLT-481): element-wise decoding and the missing parsers
     * retire this restriction; the allow-list goes with them.
     */
    private static readonly READABLE_ARRAY_ELEMENT_TYPES: ReadonlySet<string> = new Set([
        "boolean",
        "int2",
        "int4",
        "int8",
        "float4",
        "float8",
        "text",
        "varchar",
        "uuid",
        "bytea",
        "json",
        "jsonb",
        "date",
        "time",
        "timestamp",
        "timestamptz",
    ]);

    /**
     * A fresh array declaration over this element type (one
     * dimension). Nullability, defaults and every other fact are
     * declared on the array, after `array()`; the element's column-name
     * override alone travels onto it.
     */
    public array(): ArrayColumnDefinition<Fresh<readonly State["type"][]>>
    {
        this.requireReadableArrayElement();
        this.requireBareElement();

        return new ArrayColumnDefinition(this, { columnName: this.columnName });
    }

    private requireReadableArrayElement(): void
    {
        if (ScalarColumnDefinition.READABLE_ARRAY_ELEMENT_TYPES.has(this.sqlType) === false)
        {
            throw new SchemaDefinitionError(
                `an array of '${this.sqlType}' would not read back as the type it declares — the driver parses the built-in ` +
                `array types only. Declare the element as one of those (an enum's values as text().oneOf([...]), citext as ` +
                `text()) or hold the collection in a jsonb column.`,
                { tableName: null, columnName: null }
            );
        }

        if (this.declaredDecode !== DeclaredDecode.None)
        {
            throw new SchemaDefinitionError(
                `an array element cannot carry the '${this.declaredDecode}' decode — a declared decode converts ONE cell, not ` +
                `each element, so the elements would arrive undecoded under a type that says otherwise. Drop the decode and ` +
                `convert the elements where you read them.`,
                { tableName: null, columnName: null }
            );
        }
    }

    /**
     * The array declaration is built fresh, carrying the element's
     * column-name override and nothing else — a fact declared on the
     * element would silently vanish. Refused instead: the fact belongs
     * on the array.
     */
    private requireBareElement(): void
    {
        if (this.identityGeneration !== null)
        {
            throw new SchemaDefinitionError(
                "array() cannot lift an identity column — an identity is one integer column with its own sequence, and an array of them has none",
                { tableName: null, columnName: null }
            );
        }

        const elementFacts: readonly (readonly [modifierName: string, isDeclared: boolean])[] = [
            ["nullable()", this.isNullable],
            ["default()", this.defaultValue !== null],
            ["primaryKey()", this.isPrimary],
            ["references()", this.reference !== null],
            ["unique()", this.isUnique],
            ["index()", this.isIndexed],
            ["comment()", this.commentText !== null],
            ["generatedAs()", this.generation !== null],
        ];
        const declaredFact = elementFacts.find(([, isDeclared]) => isDeclared);

        if (declaredFact !== undefined)
        {
            throw new SchemaDefinitionError(
                `array() lifts a bare element — '${declaredFact[0]}' was declared on the element; declare nullable(), default(), ` +
                `primaryKey(), references(), unique(), index(), comment() and generatedAs() on the array, after array()`,
                { tableName: null, columnName: null }
            );
        }
    }
}
