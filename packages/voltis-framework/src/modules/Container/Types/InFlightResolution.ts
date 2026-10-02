import type { CircularDependencyDetector } from "@voltis/modules/Container/CircularDependencyDetector";

/**
 * One construction of a cached registration, recorded while the
 * resolution that started it is still waiting for it to settle. Every
 * concurrent resolution of the same key in the same cache scope awaits
 * `settlement` instead of constructing a second instance;
 * `originatingDetector` is the detector of the resolution that started
 * it, which a waiter consults to refuse a wait that could never end.
 */
export type InFlightResolution = {
    readonly resolutionKey: string;
    readonly settlement: Promise<unknown>;
    readonly originatingDetector: CircularDependencyDetector;
};
