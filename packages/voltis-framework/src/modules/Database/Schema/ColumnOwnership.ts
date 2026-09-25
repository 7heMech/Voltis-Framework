import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { TableReference } from "@voltis/modules/Database/Schema/TableReference";

/**
 * Which table reference built a column reference. A column knows its
 * table only by alias (`users.email.$table` is `"users"`), while the
 * reference holds what a caller holding just the column may need — the
 * definition with its `connection` setting, the schema and the primary
 * key. The database validation rules take a bare column
 * (`.unique(users.email)`) and look their table up here.
 *
 * `TableReference` records every column it builds, so `table()` and
 * `alias()` both register — and so does the temporary reference
 * `table()` hands its constraint callbacks, harmlessly. Named-query,
 * CTE and values-source columns are never recorded: they belong to no
 * declared table, and `ownerOf()` answers `null` for them.
 *
 * Held in a `WeakMap` keyed by the column object, so a reference and
 * its columns stay collectable. It carries no binding state, so it
 * needs no reset between tests; each installed copy of the framework
 * keeps its own map, so a column built by another copy has no owner
 * here.
 */
export class ColumnOwnership
{
    private static readonly owners: WeakMap<object, TableReference<string, ColumnDefinitions>> = new WeakMap();

    public static record(column: object, owner: TableReference<string, ColumnDefinitions>): void
    {
        ColumnOwnership.owners.set(column, owner);
    }

    public static ownerOf(column: object): TableReference<string, ColumnDefinitions> | null
    {
        return ColumnOwnership.owners.get(column) ?? null;
    }
}
