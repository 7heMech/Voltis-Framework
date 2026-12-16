// The domain layer's bases — entities, aggregate roots, value objects and
// domain events — with the identity an entity is created with. Pure: no
// IO, and nothing from the persistence layer.
export { Entity } from "#voltis/modules/Domain/Entity";
export { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
export { ValueObject } from "#voltis/modules/Domain/ValueObject";
export { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
export { Identity } from "#voltis/modules/Domain/Identity";
export type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";

// Mechanism errors — something the domain layer could not do, as opposed
// to a business rule it refused (those extend DomainException from
// voltis/exceptions). Catch the family with
// `{ exceptions: [DomainModelError], handler }`.
export { DomainModelError } from "#voltis/modules/Domain/Errors/DomainModelError";
export { EntityIdentityNotAssignedError } from "#voltis/modules/Domain/Errors/EntityIdentityNotAssignedError";
export { InvalidEntityKeyError } from "#voltis/modules/Domain/Errors/InvalidEntityKeyError";
export { DomainEventNotReleasedError } from "#voltis/modules/Domain/Errors/DomainEventNotReleasedError";
export type { InvalidEntityKeyReason } from "#voltis/modules/Domain/Types/InvalidEntityKeyReason";
