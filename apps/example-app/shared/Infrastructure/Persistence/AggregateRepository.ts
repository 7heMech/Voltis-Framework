import { AggregateRepository as FrameworkAggregateRepository } from 'voltis/database';
import type { AnyTable } from 'voltis/database';
import type { AggregateRoot, EntityKey } from 'voltis/domain';

// The app-level base for aggregate repositories: a repository whose
// objects are aggregate roots, mapped to and from the table's row by its
// toDomain / toRow pair, with the parts each root owns. Concrete
// aggregate repositories extend this, never voltis/database's
// AggregateRepository directly, so app-wide repository behaviour has one
// home.
export abstract class AggregateRepository<
    TableType extends AnyTable,
    RootType extends AggregateRoot<EntityKey>,
    PartsType = {}
> extends FrameworkAggregateRepository<TableType, RootType, PartsType>
{
}
