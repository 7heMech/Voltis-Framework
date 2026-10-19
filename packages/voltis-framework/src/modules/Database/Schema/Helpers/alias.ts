import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { Table } from "@voltis/modules/Database/Schema/Types/Table";
import type { KeptTableMarks } from "@voltis/modules/Database/Schema/Types/TableMarks";

/**
 * A second reference to a declared table under another alias — the
 * self-join and repeated-join primitive. Aliases are query-local; the
 * underlying table name is unchanged.
 */
export function alias<Source extends TableReference<string, ColumnDefinitions>, Alias extends string>(
    source: Source,
    tableAlias: Alias
): Table<Alias, Source["$definitions"]> & KeptTableMarks<Source>
{
    // The same lens cast as `table()`: the new reference builds its
    // column objects from the same definition under the new alias, and
    // keeps every mark its source carries for an option it was declared
    // without.
    return new TableReference(source.$definition, tableAlias) as unknown as Table<Alias, Source["$definitions"]> & KeptTableMarks<Source>;
}
