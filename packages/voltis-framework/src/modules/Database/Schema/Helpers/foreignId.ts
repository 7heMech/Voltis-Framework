import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import type { BigintColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";
import type { Override } from "#voltis/modules/Database/Schema/Types/Override";
import type { ReferenceOptions } from "#voltis/modules/Database/Schema/Types/ReferenceOptions";
import type { ReferencesThunk } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * A foreign key to an `idPrimaryKey()` —
 * `bigint().asNumber().references(target, options)`: an int8 read as
 * a number, referencing the target column with the given actions.
 * Chain `.nullable()` for an optional relation. The column name stays
 * the last argument, with or without options:
 * `foreignId(() => teams.id, 'team_id')`,
 * `foreignId(() => teams.id, { onDelete: 'set null' }, 'team_id')`.
 */
export function foreignId(target: ReferencesThunk, columnName?: string): BigintColumnDefinition<Override<Fresh<string>, { type: number }>, "int8">;
export function foreignId(
    target: ReferencesThunk,
    options: ReferenceOptions,
    columnName?: string
): BigintColumnDefinition<Override<Fresh<string>, { type: number }>, "int8">;
export function foreignId(
    target: ReferencesThunk,
    optionsOrColumnName?: ReferenceOptions | string,
    columnName?: string
): BigintColumnDefinition<Override<Fresh<string>, { type: number }>, "int8">
{
    const options = typeof optionsOrColumnName === "object" ? optionsOrColumnName : {};
    const resolvedColumnName = typeof optionsOrColumnName === "string" ? optionsOrColumnName : columnName;

    return bigint(resolvedColumnName).asNumber().references(target, options);
}
