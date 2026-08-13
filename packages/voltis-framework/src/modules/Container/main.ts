export { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
export { ContainerDisposedError } from "@voltis/modules/Container/ContainerDisposedError";
export { Lifetime } from "@voltis/modules/Container/Types/Lifetime";

// The global-slot escape hatch is deliberately public: userland facades
// construct `GlobalServiceSlot` directly, and the typed not-bound error
// is part of that contract. Framework internals keep importing the deep
// `@voltis/modules/Container/GlobalSlots/*` paths, never this barrel.
export { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
export type { FacadeSlotOptions, GlobalServiceSlotOptions } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
export { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
export { InvalidFacadeSlotNameError } from "@voltis/modules/Container/GlobalSlots/Errors/InvalidFacadeSlotNameError";
export { NullServiceBindError } from "@voltis/modules/Container/GlobalSlots/Errors/NullServiceBindError";
export { SlotSealedError } from "@voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";
export type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";
export type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
export type { ServiceFactory, FactoryResolutionContext } from "@voltis/modules/Container/Types/ServiceFactory";
export type {
    CompiledClassRegistry,
    CompiledModuleEntry,
} from "@voltis/modules/Container/Types/CompiledClassRegistry";
