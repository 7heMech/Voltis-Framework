import { AggregateRoot as FrameworkAggregateRoot } from 'voltis/domain';
import type { EntityKey } from 'voltis/domain';

// The app-level extension point for aggregate roots. The roots
// themselves live in their module's Domain/Entities/: an aggregate
// belongs to one module, never to shared/. It extends voltis/domain's
// AggregateRoot directly, not the shared Entity, so an addition to
// shared/Domain/Entity.ts does not reach aggregate roots: add anything
// roots should share here as well.
export abstract class AggregateRoot<IdType extends EntityKey> extends FrameworkAggregateRoot<IdType>
{
}
