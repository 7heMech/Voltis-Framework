// TODO: import { Repository as FrameworkRepository } from 'voltis/database' once database module is built
// TODO: extend FrameworkRepository<EntityType, ModelType> — framework base provides findById, save, delete, all
//       via the query builder using the declared table and toDomain/toModel implementations

export abstract class Repository<EntityType, ModelType>
{
    protected abstract readonly table: string;

    protected abstract toDomain(model: ModelType): EntityType;

    protected abstract toModel(entity: EntityType): ModelType;

    // App-wide additions go here as the app grows (soft deletes, tenant scoping, auditing, etc.)
    // But these extra features should come from the framework itself. However, the user is free
    // to extend the repository with additional methods as the app grows.
}
