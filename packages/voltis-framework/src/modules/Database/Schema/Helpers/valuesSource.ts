import { ValuesSource } from "#voltis/modules/Database/Schema/ValuesSource";
import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { RowOf } from "#voltis/modules/Database/Schema/Types/RowOf";
import type { ValuesTable } from "#voltis/modules/Database/Schema/Types/ValuesTable";

/**
 * A typed `VALUES` list as a row source — `valuesSource('incoming',
 * { sku: text(), qty: integer(), plan: planType }, rows)`: the column
 * builders give every cell its cast, so Postgres can type the list
 * under binds and an enum column compares as the enum. Every row
 * supplies every column; every check runs here, at declaration.
 */
export function valuesSource<Alias extends string, Definitions extends ColumnDefinitions>(
    alias: Alias,
    definitions: Definitions,
    rows: readonly RowOf<Definitions>[]
): ValuesTable<Alias, Definitions>
{
    // The lens cast `table()` performs: the runtime source carries the
    // column objects as own properties built from exactly these
    // definitions, and `ValuesTable` is the type that names them.
    return new ValuesSource(alias, definitions, rows) as unknown as ValuesTable<Alias, Definitions>;
}
