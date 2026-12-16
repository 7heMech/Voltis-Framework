import { ArrayColumn } from "#voltis/modules/Database/Query/Expressions/Columns/ArrayColumn";
import { BinaryColumn } from "#voltis/modules/Database/Query/Expressions/Columns/BinaryColumn";
import { BooleanColumn } from "#voltis/modules/Database/Query/Expressions/Columns/BooleanColumn";
import { ColumnExpressionParts } from "#voltis/modules/Database/Query/Expressions/Internal/ColumnExpressionParts";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { EncryptedColumn } from "#voltis/modules/Database/Query/Expressions/Columns/EncryptedColumn";
import { EncryptedColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { EnumColumn } from "#voltis/modules/Database/Query/Expressions/Columns/EnumColumn";
import { EnumColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { EnumExpression } from "#voltis/modules/Database/Query/Expressions/EnumExpression";
import { JsonColumn } from "#voltis/modules/Database/Query/Expressions/Columns/JsonColumn";
import { JsonColumnDefinition } from "#voltis/modules/Database/Schema/Columns/JsonColumnDefinition";
import { JsonExpression } from "#voltis/modules/Database/Query/Expressions/JsonExpression";
import { JsonLeafColumn } from "#voltis/modules/Database/Query/Expressions/Columns/JsonLeafColumn";
import { JsonLeafExpression } from "#voltis/modules/Database/Query/Expressions/JsonLeafExpression";
import { NumericColumn } from "#voltis/modules/Database/Query/Expressions/Columns/NumericColumn";
import { OpaqueColumn } from "#voltis/modules/Database/Query/Expressions/Columns/OpaqueColumn";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { TemporalColumn } from "#voltis/modules/Database/Query/Expressions/Columns/TemporalColumn";
import { TemporalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import { TemporalExpression } from "#voltis/modules/Database/Query/Expressions/TemporalExpression";
import { TextColumn } from "#voltis/modules/Database/Query/Expressions/Columns/TextColumn";
import { TextColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import { TextExpression } from "#voltis/modules/Database/Query/Expressions/TextExpression";
import { TsVectorColumn } from "#voltis/modules/Database/Query/Expressions/Columns/TsVectorColumn";
import { TsVectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import { TsVectorExpression } from "#voltis/modules/Database/Query/Expressions/TsVectorExpression";
import { VectorColumn } from "#voltis/modules/Database/Query/Expressions/Columns/VectorColumn";
import { VectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import { VectorExpression } from "#voltis/modules/Database/Query/Expressions/VectorExpression";
import type { AnyExpression } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { ColumnDefinition } from "#voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { ColumnIdentity } from "#voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnOwner } from "#voltis/modules/Database/Schema/Types/ColumnOwner";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/**
 * Builds the column class for a column, keyed on its family literal
 * and fail-closed. `create` builds a table's column from its
 * declaration: the families that carry facts beyond the literal (a
 * text column's pattern-operator flag, an enum's type, a temporal's
 * kind, a vector's dimensions) are checked for the declaration class
 * that carries them, so a family and a class can never disagree
 * silently. `deriveFrom` builds a named query's column from the
 * expression that produced it, carrying the same facts off the
 * expression — an enum keeps its casts, a temporal its kind, a JSON
 * leaf its leaf comparison — so the column behaves as its source did.
 */
export class ColumnReferenceFactory
{
    public static create(
        identity: ColumnIdentity<string, string>,
        definition: ColumnDefinition<ColumnState, ColumnFamily, string>,
        owner: ColumnOwner
    ): ColumnExpression
    {
        const parts = ColumnExpressionParts.build(identity, definition, owner);

        switch (definition.family)
        {
            case ColumnFamily.Numeric:
                return new NumericColumn(identity, parts);
            case ColumnFamily.Text:
                return new TextColumn(
                    identity,
                    parts,
                    ColumnReferenceFactory.requireClass(definition, TextColumnDefinition, identity).hasPatternOperators
                );
            case ColumnFamily.Enum:
                return new EnumColumn(identity, parts, ColumnReferenceFactory.requireClass(definition, EnumColumnDefinition, identity).enumType);
            case ColumnFamily.Boolean:
                return new BooleanColumn(identity, parts);
            case ColumnFamily.Temporal:
                return new TemporalColumn(
                    identity,
                    parts,
                    ColumnReferenceFactory.requireClass(definition, TemporalColumnDefinition, identity).temporalKind
                );
            case ColumnFamily.Jsonb:
                return new JsonColumn(
                    identity,
                    parts,
                    ColumnReferenceFactory.requireClass(definition, JsonColumnDefinition, identity).sqlType === "jsonb"
                );
            case ColumnFamily.Binary:
                return new BinaryColumn(identity, parts);
            case ColumnFamily.Array:
                return new ArrayColumn(identity, parts);
            case ColumnFamily.Vector:
                return new VectorColumn(
                    identity,
                    parts,
                    ColumnReferenceFactory.requireClass(definition, VectorColumnDefinition, identity).dimensions
                );
            case ColumnFamily.Fulltext:
                return new TsVectorColumn(
                    identity,
                    parts,
                    ColumnReferenceFactory.requireClass(definition, TsVectorColumnDefinition, identity).textSearchConfiguration
                );
            case ColumnFamily.Opaque:
                return new OpaqueColumn(identity, parts);
            case ColumnFamily.Encrypted:
                ColumnReferenceFactory.requireClass(definition, EncryptedColumnDefinition, identity);

                return new EncryptedColumn(identity, parts);
            default:
                return ColumnReferenceFactory.unknownFamily(definition.family, identity);
        }
    }

    public static deriveFrom(identity: ColumnIdentity<string, string>, source: AnyExpression): ColumnExpression
    {
        const parts = ColumnExpressionParts.derive(identity, source);

        // A leaf's runtime family is jsonb for the projection, but a
        // column over it must compare as the leaf did, not as a
        // document.
        if (source instanceof JsonLeafExpression)
        {
            return new JsonLeafColumn(identity, parts);
        }

        switch (source.family)
        {
            case ColumnFamily.Numeric:
                return new NumericColumn(identity, parts);
            case ColumnFamily.Text:
                return new TextColumn(identity, parts, source instanceof TextExpression ? source.supportsPatternOperators : true);
            case ColumnFamily.Enum:
                if (source instanceof EnumExpression)
                {
                    return new EnumColumn(identity, parts, source.enumType);
                }

                throw new QueryBuildError(
                    `the column '${identity.propertyName}' of '${identity.tableAlias}' is enum-typed but the expression ` +
                    `that produced it carries no enum type`
                );
            case ColumnFamily.Boolean:
                return new BooleanColumn(identity, parts);
            case ColumnFamily.Temporal:
                return new TemporalColumn(identity, parts, source instanceof TemporalExpression ? source.temporalKind : null);
            case ColumnFamily.Jsonb:
                return new JsonColumn(identity, parts, source instanceof JsonExpression ? source.supportsJsonbOperators : true);
            case ColumnFamily.Binary:
                return new BinaryColumn(identity, parts);
            case ColumnFamily.Array:
                return new ArrayColumn(identity, parts);
            case ColumnFamily.Vector:
                return new VectorColumn(identity, parts, source instanceof VectorExpression ? source.declaredDimensions : null);
            case ColumnFamily.Fulltext:
                return new TsVectorColumn(identity, parts, source instanceof TsVectorExpression ? source.configuration : null);
            case ColumnFamily.Opaque:
                return new OpaqueColumn(identity, parts);
            case ColumnFamily.Encrypted:
                return new EncryptedColumn(identity, parts);
            default:
                return ColumnReferenceFactory.unknownFamily(source.family, identity);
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
