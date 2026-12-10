import type { UnhandledRejectionPolicy } from "@voltis/modules/System/Enums/UnhandledRejectionPolicy";
import type { UncaughtFailureReporter } from "@voltis/modules/System/UncaughtFailures/UncaughtFailureReporter";

/** The two process events an uncaught failure arrives as. */
export type UncaughtFailureEventName = "uncaughtException" | "unhandledRejection";

/**
 * Where the guard binds its listeners: `process` in a running
 * application, and a stand-in in a unit test, since the test runner takes
 * these events for itself.
 */
export type UncaughtFailureEventSource = {
    on(eventName: UncaughtFailureEventName, listener: (failure: unknown) => void): unknown;
    off(eventName: UncaughtFailureEventName, listener: (failure: unknown) => void): unknown;
};

export type UncaughtFailureGuardOptions = {
    readonly eventSource: UncaughtFailureEventSource;
    readonly reporter: UncaughtFailureReporter;
    readonly unhandledRejectionPolicy: UnhandledRejectionPolicy;

    /**
     * Runs work in an async context taken before any request began, so
     * what follows a fatal failure never runs inside the scope,
     * transaction or log frame of the code that failed.
     */
    readonly runOutsideFailingContext: (work: () => void) => void;

    /** Called for the first fatal failure. Must not throw. */
    readonly onFatalFailure: () => void;

    /** Called for every fatal failure after the first. Must not throw. */
    readonly onRepeatedFatalFailure: () => void;
};
