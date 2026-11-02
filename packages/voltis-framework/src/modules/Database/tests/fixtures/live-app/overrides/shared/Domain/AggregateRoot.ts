// Composed over `live-app` as `shared/Domain/AggregateRoot.ts`.
import { AggregateRoot as FrameworkAggregateRoot } from "@voltis/modules/Domain/main";
import type { EntityKey } from "@voltis/modules/Domain/main";

// The app-level base for aggregate roots, as a new app's shared tree
// declares it.
export abstract class AggregateRoot<IdType extends EntityKey> extends FrameworkAggregateRoot<IdType>
{
}
