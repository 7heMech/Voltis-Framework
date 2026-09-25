import type { TableReference } from 'voltis/database';

/**
 * The app-level repository base: the one place that knows both the
 * domain entity and the table's row — the row being the shape
 * `InferRow<typeof table>` infers from the declaration, never a
 * hand-written class. Concrete repositories extend this, never the
 * framework directly, so app-wide behaviour has one home.
 *
 * TODO: extend the framework's repository base from 'voltis/database'
 * once the ORM phase ships it — findById, save, delete and all arrive
 * through the query builder over the declared table and the
 * toDomain / toRow pair below.
 */
export abstract class Repository<EntityType, RowType>
{
    /** The table this repository persists — the reference table() returns, over any column set. */
    protected abstract readonly table: TableReference<string, {}>;

    protected abstract toDomain(row: RowType): EntityType;

    protected abstract toRow(entity: EntityType): RowType;

    // TODO:
    // App-wide additions go here as the app grows (soft deletes, tenant scoping, auditing, etc.)
    // But these extra features should come from the framework itself. However, the user is free
    // to extend the repository with additional methods as the app grows.
}
