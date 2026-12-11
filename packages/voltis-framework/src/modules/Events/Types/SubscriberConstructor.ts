import type { SubscriptionRegistrar } from "#voltis/modules/Events/SubscriptionRegistrar";

/**
 * A subscriber class: a class extending the application layer's
 * `Subscriber`, with a static `subscribe()` that declares which events
 * it handles and how. The container resolves it for each dispatch, so
 * it may declare constructor dependencies.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]` lets a subscriber class declare whatever constructor dependencies the container injects, as `ServiceConstructor` does.
export type SubscriberConstructor<SubscriberType extends object = object> = (new (...args: any[]) => SubscriberType) & {
    readonly subscribe: (events: SubscriptionRegistrar<SubscriberType>) => void;
};
