export { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
export { ContainerDisposedError } from "#voltis/modules/Container/ContainerDisposedError";
export { CaptiveDependencyError } from "#voltis/modules/Container/Errors/CaptiveDependencyError";
export { CaptiveResolutionError } from "#voltis/modules/Container/Errors/CaptiveResolutionError";
export { RequestScopedResolutionWithoutStoreError } from "#voltis/modules/Container/Errors/RequestScopedResolutionWithoutStoreError";
export { Lifetime } from "#voltis/modules/Container/Types/Lifetime";

// The global-slot escape hatch is deliberately public: userland facades
// construct `GlobalServiceSlot` directly, and the typed not-bound error
// is part of that contract. Framework internals keep importing the deep
// `#voltis/modules/Container/GlobalSlots/*` paths, never this barrel.
export { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
export type { FacadeSlotOptions, GlobalServiceSlotOptions } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
export { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
export { InvalidFacadeSlotNameError } from "#voltis/modules/Container/GlobalSlots/Errors/InvalidFacadeSlotNameError";
export { NullServiceBindError } from "#voltis/modules/Container/GlobalSlots/Errors/NullServiceBindError";
export { SlotSealedError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";

// The request-scope layer sits beside it: RequestScopedServiceSlot is the
// per-request facade primitive (bound a token + container recipe, resolved
// through the active frame); container.runInScope(...) is how out-of-band
// work (scripts, scheduled tasks, warm-ups) runs in a scope of its own,
// ended with the work's outcome; and RequestScope.run(...) is the low-level
// primitive tests open a frame with, leaving the store's disposal to them.
// RequestScopedInstanceStore is exported as a TYPE only —
// container.createRequestScopedInstanceStore() is the sanctioned way to
// obtain one.
export { RequestScopedServiceSlot } from "#voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
export { FacadeLifetimeMismatchError } from "#voltis/modules/Container/GlobalSlots/Errors/FacadeLifetimeMismatchError";
export { RequestScopedLifetimeMismatchError } from "#voltis/modules/Container/GlobalSlots/Errors/RequestScopedLifetimeMismatchError";
export { SlotKindCollisionError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotKindCollisionError";
export { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
export { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
export type { RequestScopeFrame } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
export { NoActiveRequestScopeError } from "#voltis/modules/Container/RequestScope/Errors/NoActiveRequestScopeError";
export { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
export type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
export type { ScopeOutcome } from "#voltis/modules/Container/Types/ScopeOutcome";
export type { ServiceToken } from "#voltis/modules/Container/Types/ServiceToken";
export type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
export type { ServiceFactory, FactoryResolutionContext } from "#voltis/modules/Container/Types/ServiceFactory";
export type {
    CompiledClassRegistry,
    CompiledModuleEntry,
} from "#voltis/modules/Container/Types/CompiledClassRegistry";
