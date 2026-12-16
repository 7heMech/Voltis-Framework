// Composed over `minimal-app` as `shared/Infrastructure/Persistence/TableRepository.ts`.
import { TableRepository as FrameworkTableRepository } from "#voltis/modules/Database/main";
import type { AnyTable, MutableRow } from "#voltis/modules/Database/main";

// The app-level base for table repositories, as a new app's shared tree
// declares it.
export abstract class TableRepository<
    TableType extends AnyTable,
    RowType extends MutableRow<TableType> = MutableRow<TableType>
> extends FrameworkTableRepository<TableType, RowType>
{
}
