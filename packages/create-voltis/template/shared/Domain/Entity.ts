import { Entity as FrameworkEntity } from 'voltis/domain';
import type { EntityKey } from 'voltis/domain';

// The app-level extension point for entities. Concrete entities extend
// this (never voltis/domain's Entity directly), so behaviour every entity
// in the app shares has one home. The framework base supplies getId(),
// hasId() and equals() over the Identity passed to its constructor
// (Identity.of / pending / uuid).
export abstract class Entity<IdType extends EntityKey> extends FrameworkEntity<IdType>
{
}
