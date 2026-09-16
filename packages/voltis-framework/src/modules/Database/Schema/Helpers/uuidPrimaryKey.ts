import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { uuidv7 } from "@voltis/modules/Database/Query/Helpers/uuidv7";
import type { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";

/**
 * The conventional uuid key — `uuid().default(uuidv7()).primaryKey()`:
 * a time-ordered uuid the server generates when an insert omits the
 * column, so the key is optional in an insert and a caller may still
 * supply one. The state is written out rather than inferred: if the
 * chain ever disagrees with it, the compiler fails here, not in
 * userland.
 */
export function uuidPrimaryKey(
    columnName?: string
): TextColumnDefinition<{ type: string; nullable: false; hasDefault: true; primary: true; generated: false }, "uuid">
{
    return uuid(columnName).default(uuidv7()).primaryKey();
}
