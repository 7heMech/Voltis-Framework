import type { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";

/**
 * What the event dispatcher hands a `FrameworkEventDispatcher`: the one
 * path that delivers a framework event to its listeners, and a name for
 * an event's class that survives minification.
 */
export type FrameworkEventDelivery = {
    readonly deliver: (event: FrameworkEvent) => Promise<void>;
    readonly nameOf: (event: FrameworkEvent) => string;
};
