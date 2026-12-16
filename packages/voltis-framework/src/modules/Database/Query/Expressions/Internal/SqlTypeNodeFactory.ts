import { ArrayColumnDefinition } from "#voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import { EnumColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { TemporalKind } from "#voltis/modules/Database/Schema/Types/TemporalKind";
import type { ColumnDefinition } from "#voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { SqlTypeNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { TemporalSqlType } from "#voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";

/** The reverse of the temporal declaration's pin: the SQL type each kind's values bind back under. */
const TEMPORAL_SQL_TYPES: Readonly<Record<TemporalKind, TemporalSqlType>> = {
    [TemporalKind.Instant]: "timestamptz",
    [TemporalKind.LocalDateTime]: "timestamp",
    [TemporalKind.LocalDate]: "date",
    [TemporalKind.LocalTime]: "time",
};

/**
 * The SQL type node a column declaration stands for — what `cast()`
 * casts to and what a `VALUES` source casts every cell to: an enum by
 * its schema-qualified type name (user-defined, so the grammar quotes
 * it), an array as its element's type under the array marker, and
 * anything else by the declaration's SQL type name. The two bare
 * forms serve the keyset walks: `text` for a boundary projected as the
 * server's own literal, and a temporal kind's type to bind it back.
 */
export class SqlTypeNodeFactory
{
    /** A built-in type by name — emitted bare by the grammar, never quoted. */
    public static builtIn(typeName: string): SqlTypeNode
    {
        return { kind: "sql_type", typeName, schemaName: null, isUserDefined: false, isArray: false };
    }

    public static forTemporalKind(kind: TemporalKind): SqlTypeNode
    {
        return SqlTypeNodeFactory.builtIn(TEMPORAL_SQL_TYPES[kind]);
    }

    public static forDefinition(definition: ColumnDefinition<ColumnState, ColumnFamily, string>): SqlTypeNode
    {
        if (definition instanceof ArrayColumnDefinition)
        {
            return { ...SqlTypeNodeFactory.forDefinition(definition.elementDefinition), isArray: true };
        }

        if (definition instanceof EnumColumnDefinition)
        {
            return {
                kind: "sql_type",
                typeName: definition.enumType.typeName,
                schemaName: definition.enumType.schemaName,
                isUserDefined: true,
                isArray: false,
            };
        }

        return SqlTypeNodeFactory.builtIn(definition.sqlType);
    }
}
