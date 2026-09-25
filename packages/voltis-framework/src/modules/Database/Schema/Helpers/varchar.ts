import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/**
 * A `varchar` column, unbounded or with its length (`varchar(255)`) —
 * recorded only; the column name stays the last argument.
 */
export function varchar(columnName?: string): TextColumnDefinition<Fresh<string>, "varchar">;
export function varchar(maximumLength: number, columnName?: string): TextColumnDefinition<Fresh<string>, "varchar">;
export function varchar(lengthOrColumnName?: number | string, columnName?: string): TextColumnDefinition<Fresh<string>, "varchar">
{
    const maximumLength = typeof lengthOrColumnName === "number" ? lengthOrColumnName : null;
    const resolvedColumnName = typeof lengthOrColumnName === "string" ? lengthOrColumnName : (columnName ?? null);

    return new TextColumnDefinition(
        "varchar",
        { hasPatternOperators: true, allowedValues: null, collation: null, maximumLength },
        { columnName: resolvedColumnName }
    );
}
