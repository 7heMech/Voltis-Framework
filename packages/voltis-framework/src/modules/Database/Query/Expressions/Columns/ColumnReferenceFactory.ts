import { ArrayColumn } from "@voltis/modules/Database/Query/Expressions/Columns/ArrayColumn";
import { BinaryColumn } from "@voltis/modules/Database/Query/Expressions/Columns/BinaryColumn";
import { BooleanColumn } from "@voltis/modules/Database/Query/Expressions/Columns/BooleanColumn";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { EnumColumn } from "@voltis/modules/Database/Query/Expressions/Columns/EnumColumn";
import { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { JsonColumn } from "@voltis/modules/Database/Query/Expressions/Columns/JsonColumn";
import { NumericColumn } from "@voltis/modules/Database/Query/Expressions/Columns/NumericColumn";
import { OpaqueColumn } from "@voltis/modules/Database/Query/Expressions/Columns/OpaqueColumn";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { TemporalColumn } from "@voltis/modules/Database/Query/Expressions/Columns/TemporalColumn";
import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import { TextColumn } from "@voltis/modules/Database/Query/Expressions/Columns/TextColumn";
import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import { TsVectorColumn } from "@voltis/modules/Database/Query/Expressions/Columns/TsVectorColumn";
import { VectorColumn } from "@voltis/modules/Database/Query/Expressions/Columns/VectorColumn";
import { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { ColumnIdentity } from "@voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * Builds the column class for a declaration, keyed on its family
 * literal and fail-closed: the families that carry facts beyond the
 * literal (a text column's pattern-operator flag, an enum's type, a
 * temporal's kind, a vector's dimensions) are checked for the
 * declaration class that carries them, so a family and a class can
 * never disagree silently.
 */
export class ColumnReferenceFactory
{
    public static create(
        identity: ColumnIdentity<string, string>,
        definition: ColumnDefinition<ColumnState, ColumnFamily, string>
    ): ColumnExpression
    {
        switch (definition.family)
        {
            case ColumnFamily.Numeric:
                return new NumericColumn(identity, definition as ColumnDefinition<ColumnState, "numeric", string>);
            case ColumnFamily.Text:
                return new TextColumn(identity, ColumnReferenceFactory.requireClass(definition, TextColumnDefinition, identity));
            case ColumnFamily.Enum:
                return new EnumColumn(identity, ColumnReferenceFactory.requireClass(definition, EnumColumnDefinition, identity));
            case ColumnFamily.Boolean:
                return new BooleanColumn(identity, definition as ColumnDefinition<ColumnState, "boolean", string>);
            case ColumnFamily.Temporal:
                return new TemporalColumn(identity, ColumnReferenceFactory.requireClass(definition, TemporalColumnDefinition, identity));
            case ColumnFamily.Jsonb:
                return new JsonColumn(identity, definition as ColumnDefinition<ColumnState, "jsonb", string>);
            case ColumnFamily.Binary:
                return new BinaryColumn(identity, definition as ColumnDefinition<ColumnState, "binary", string>);
            case ColumnFamily.Array:
                return new ArrayColumn(identity, definition as ColumnDefinition<ColumnState, "array", string>);
            case ColumnFamily.Vector:
                return new VectorColumn(identity, ColumnReferenceFactory.requireClass(definition, VectorColumnDefinition, identity));
            case ColumnFamily.Fulltext:
                return new TsVectorColumn(identity, definition as ColumnDefinition<ColumnState, "fulltext", string>);
            case ColumnFamily.Opaque:
                return new OpaqueColumn(identity, definition as ColumnDefinition<ColumnState, "opaque", string>);
            default:
                return ColumnReferenceFactory.unknownFamily(definition.family, identity);
        }
    }

    private static requireClass<DefinitionClass>(
        definition: ColumnDefinition<ColumnState, ColumnFamily, string>,
        definitionClass: new (...constructorArguments: never[]) => DefinitionClass,
        identity: ColumnIdentity<string, string>
    ): DefinitionClass
    {
        if (definition instanceof definitionClass)
        {
            return definition;
        }

        throw new SchemaDefinitionError(
            `the '${definition.family}' family expects its own declaration class`,
            { tableName: identity.tableAlias, columnName: identity.propertyName }
        );
    }

    private static unknownFamily(family: never, identity: ColumnIdentity<string, string>): never
    {
        throw new SchemaDefinitionError(
            `unknown column family '${String(family)}'`,
            { tableName: identity.tableAlias, columnName: identity.propertyName }
        );
    }
}
