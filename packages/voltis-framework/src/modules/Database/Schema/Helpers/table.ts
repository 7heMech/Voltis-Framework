import { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { Table } from "@voltis/modules/Database/Schema/Types/Table";
import type { TableOptions } from "@voltis/modules/Database/Schema/Types/TableOptions";

/**
 * Declares a table: one typed column reference per property plus the
 * `$`-prefixed metadata. Every declaration check runs here, at
 * module load — a mistake surfaces at boot, never at first query.
 */
export function table<Name extends string, Definitions extends ColumnDefinitions>(
    name: Name,
    definitions: Definitions,
    options: TableOptions<Definitions> = {}
): Table<Name, Definitions>
{
    // The lens cast (the `PendingQuery.rows()` precedent): the runtime
    // reference carries the column objects as own properties built from
    // exactly these definitions, and `Table` is the type that names
    // them — the cast asserts the shape the constructor just built.
    return new TableReference(new TableDefinition(name, definitions, options), name) as unknown as Table<Name, Definitions>;
}
