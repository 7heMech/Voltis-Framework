import { TableRepository as FrameworkTableRepository } from 'voltis/database';
import type { AnyTable, MutableRow } from 'voltis/database';

// The app-level base for table repositories: a repository whose objects
// are the table's own rows, found, staged and removed as tracked rows and
// written by the request's commit. Concrete table repositories extend
// this, never voltis/database's TableRepository directly, so app-wide
// repository behaviour has one home. A repository whose rows become
// domain objects moves onto the shared AggregateRepository instead.
export abstract class TableRepository<
    TableType extends AnyTable,
    RowType extends MutableRow<TableType> = MutableRow<TableType>
> extends FrameworkTableRepository<TableType, RowType>
{
}
