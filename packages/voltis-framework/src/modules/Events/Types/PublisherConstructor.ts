import type { PublicationRegistrar } from "#voltis/modules/Events/PublicationRegistrar";

/**
 * A publisher class: a class extending the application layer's
 * `Publisher`, with a static `publish()` that declares every domain
 * event its module publishes, and as what. It is never instantiated.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]` keeps any class shape assignable; a publisher is never constructed, only read for its static `publish()`.
export type PublisherConstructor = (abstract new (...args: any[]) => object) & {
    readonly publish: (events: PublicationRegistrar) => void;
};
