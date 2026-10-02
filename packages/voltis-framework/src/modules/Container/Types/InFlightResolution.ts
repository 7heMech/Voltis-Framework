import type { ResolutionPath } from "@voltis/modules/Container/ResolutionPath";

/**
 * One construction of a cached registration, recorded while the
 * resolution that started it is still waiting for it to settle. Every
 * concurrent resolution of the same key in the same cache scope awaits
 * `settlement` instead of constructing a second instance;
 * `originatingPath` is the position that started it, which a waiter
 * consults to refuse a wait that could never end.
 */
export type InFlightResolution = {
    readonly settlement: Promise<unknown>;
    readonly originatingPath: ResolutionPath;
};
