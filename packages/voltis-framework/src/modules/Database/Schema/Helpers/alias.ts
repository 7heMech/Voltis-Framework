import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { Table } from "@voltis/modules/Database/Schema/Types/Table";

/**
 * A second reference to a declared table under another alias — the
 * self-join and repeated-join primitive. Aliases are query-local; the
 * underlying table name is unchanged.
 */
export function alias<Alias extends string, Definitions extends ColumnDefinitions>(
    source: TableReference<string, Definitions>,
    tableAlias: Alias
): Table<Alias, Definitions>
{
    // The same lens cast as `table()`: the new reference builds its
    // column objects from the same definition under the new alias.
    return new TableReference(source.$definition, tableAlias) as unknown as Table<Alias, Definitions>;
}
