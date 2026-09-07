import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ScalarColumnDefinition } from "@voltis/modules/Database/Schema/ScalarColumnDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnDefinitionPatch } from "@voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { EnumTypeIdentity } from "@voltis/modules/Database/Query/Expressions/Types/EnumTypeIdentity";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";

const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * A Postgres enum type as a column family of its own: a distinct
 * type, not text. The declaration carries the type name — schema-
 * qualified as `schema.name` — for every cast the grammar emits and
 * the `CREATE TYPE` migrations will need, and its values in
 * declaration order (the enum's ordering). Reusable across tables:
 * declare it once, use it as any column builder.
 */
export class EnumColumnDefinition<State extends ColumnState>
    extends ScalarColumnDefinition<State, "enum", string>
{
    public readonly enumType: EnumTypeIdentity;
    public readonly values: readonly string[];

    public constructor(
        private readonly declaredTypeName: string,
        values: readonly string[],
        patch: ColumnDefinitionPatch = {}
    )
    {
        super(ColumnFamily.Enum, declaredTypeName, patch);
        this.enumType = EnumColumnDefinition.parseTypeName(declaredTypeName);
        this.values = EnumColumnDefinition.requireValues(values);
    }

    /** A default must be one of the enum's own values; an expression default is recorded as given. */
    public override default(
        value: State["type"] | Expression<State["type"], never, boolean>
    ): ColumnDefinition<Override<State, { hasDefault: true }>, "enum", string>
    {
        if ((value instanceof Expression) === false && this.values.includes(value as string) === false)
        {
            throw new SchemaDefinitionError(
                `the default '${String(value)}' is not one of the enum '${this.declaredTypeName}' values`,
                { tableName: null, columnName: null }
            );
        }

        return super.default(value);
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): EnumColumnDefinition<State>
    {
        return new EnumColumnDefinition(this.declaredTypeName, this.values, { ...this.currentPatch(), ...patch });
    }

    private static parseTypeName(declaredTypeName: string): EnumTypeIdentity
    {
        const separatorIndex = declaredTypeName.indexOf(".");
        const schemaName = separatorIndex === -1 ? null : declaredTypeName.slice(0, separatorIndex);
        const typeName = separatorIndex === -1 ? declaredTypeName : declaredTypeName.slice(separatorIndex + 1);

        if (IDENTIFIER_PATTERN.test(typeName) === false || (schemaName !== null && IDENTIFIER_PATTERN.test(schemaName) === false))
        {
            throw new SchemaDefinitionError(
                `the enum type name '${declaredTypeName}' must be an identifier, optionally schema-qualified as 'schema.name'`,
                { tableName: null, columnName: null }
            );
        }

        return { typeName, schemaName };
    }

    private static requireValues(values: readonly string[]): readonly string[]
    {
        if (values.length === 0)
        {
            throw new SchemaDefinitionError("an enum needs at least one value", { tableName: null, columnName: null });
        }

        if (values.some((value) => value.length === 0 || value.includes("\0")))
        {
            throw new SchemaDefinitionError("an enum value must be a non-empty string without NUL characters", { tableName: null, columnName: null });
        }

        if (new Set(values).size !== values.length)
        {
            throw new SchemaDefinitionError("enum values must be distinct", { tableName: null, columnName: null });
        }

        return values;
    }
}
