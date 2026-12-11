import type { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceFactory } from "#voltis/modules/Container/Types/ServiceFactory";
import type { ServiceToken } from "#voltis/modules/Container/Types/ServiceToken";

/**
 * Distinguishes how a binding produces its instance.
 *
 * - `class` bindings are resolved by the container via constructor injection, walking
 *   the declared parameter types in the compiled dependency map.
 * - `factory` bindings delegate instance construction to a user-supplied function.
 *   The container treats factory-bound classes as opaque from the dependency-graph
 *   walker's perspective — the factory takes full responsibility for producing a
 *   valid instance, and constructor-parameter reachability is not validated.
 */
export const BindingKind = {
    CLASS: "class",
    FACTORY: "factory",
} as const;

export type BindingKind = typeof BindingKind[keyof typeof BindingKind];

export type ClassBinding = {
    readonly kind: typeof BindingKind.CLASS;
    readonly token: ServiceToken;
    readonly implementation: ServiceConstructor;
    readonly lifetime: Lifetime;
};

export type FactoryBinding = {
    readonly kind: typeof BindingKind.FACTORY;
    readonly token: ServiceToken;
    readonly factory: ServiceFactory;
    readonly lifetime: Lifetime;
};

export type Binding = ClassBinding | FactoryBinding;
