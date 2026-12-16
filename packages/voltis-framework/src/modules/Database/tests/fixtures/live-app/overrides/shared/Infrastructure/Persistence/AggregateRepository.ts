// Composed over `live-app` as `shared/Infrastructure/Persistence/AggregateRepository.ts`.
import { AggregateRepository as FrameworkAggregateRepository } from "#voltis/modules/Database/main";
import type { AnyTable } from "#voltis/modules/Database/main";
import type { AggregateRoot, EntityKey } from "#voltis/modules/Domain/main";

// The app-level base for aggregate repositories, as a new app's shared
// tree declares it.
export abstract class AggregateRepository<
    TableType extends AnyTable,
    RootType extends AggregateRoot<EntityKey>,
    PartsType = {}
> extends FrameworkAggregateRepository<TableType, RootType, PartsType>
{
}
