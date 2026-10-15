import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { HardDeleteTable } from "@voltis/modules/Database/Schema/Types/HardDeleteTable";
import type { Table } from "@voltis/modules/Database/Schema/Types/Table";

/**
 * A second reference to a declared table under another alias — the
 * self-join and repeated-join primitive. Aliases are query-local; the
 * underlying table name is unchanged.
 */
export function alias<Source extends TableReference<string, ColumnDefinitions>, Alias extends string>(
    source: Source,
    tableAlias: Alias
): Source extends HardDeleteTable ? Table<Alias, Source["$definitions"]> & HardDeleteTable : Table<Alias, Source["$definitions"]>
{
    // The same lens cast as `table()`: the new reference builds its
    // column objects from the same definition under the new alias, and
    // keeps the source's hard-delete mark.
    return new TableReference(source.$definition, tableAlias) as unknown as Source extends HardDeleteTable
        ? Table<Alias, Source["$definitions"]> & HardDeleteTable
        : Table<Alias, Source["$definitions"]>;
}
