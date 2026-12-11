import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import type { BigintColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BigintColumnDefinition";

/**
 * The conventional surrogate key — `bigint().asNumber().identity().primaryKey()`:
 * an int8 identity generated always, read as a number, so the column
 * has no insert or update key and a new row's key comes back through
 * `returning()`. The state is written out rather than inferred: if the
 * chain ever disagrees with it, the compiler fails here, not in
 * userland.
 */
export function idPrimaryKey(
    columnName?: string
): BigintColumnDefinition<{ type: number; nullable: false; hasDefault: false; primary: true; generated: true }, "int8">
{
    return bigint(columnName).asNumber().identity().primaryKey();
}
