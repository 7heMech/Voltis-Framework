import type { Lifetime } from "#voltis/modules/Container/Types/Lifetime";

/**
 * One step on a dependency path the captive-dependency checks report:
 * the service built at that step, and the lifetime it is registered
 * with.
 */
export type DependencyPathStep = {
    readonly label: string;
    readonly lifetime: Lifetime;
};
