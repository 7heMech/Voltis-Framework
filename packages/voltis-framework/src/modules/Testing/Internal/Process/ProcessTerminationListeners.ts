/**
 * The signals a stop is asked for with, which the code under test binds
 * listeners to: `SIGHUP` among them, which a closed terminal sends.
 */
export type TerminationSignalName = "SIGTERM" | "SIGINT" | "SIGHUP";

/** The process events an uncaught failure arrives as. */
export type UncaughtFailureEventName = "uncaughtException" | "unhandledRejection";

/** Every process event a listener of the code under test can end its run on. */
export type TerminationEventName = TerminationSignalName | UncaughtFailureEventName;

/** A listener bound on the process with `process.on()`. */
export type ProcessEventListener = (...listenerArguments: unknown[]) => void;

/** The listeners bound on the process at one moment for each termination event, each list in binding order. */
export type TerminationListenerSnapshot = Readonly<Record<TerminationEventName, readonly ProcessEventListener[]>>;

/** What a binding call returned, with the listeners it bound. */
export type ListenerBinding<ResultType> = {
    readonly result: ResultType;
    readonly listeners: TerminationListenerSnapshot;
};

/**
 * Delivers the events that end a process's run to the listeners the code
 * under test bound on this process, without a real signal or a real
 * failure: SIGTERM, SIGINT and SIGHUP, and the `uncaughtException` and
 * `unhandledRejection` events an uncaught failure arrives as. A unit suite
 * of code that stops on one (an application's `onTerminationRequest()`,
 * the queue supervisor's `run()`) binds them, then has the event delivered
 * through `process.emit()`, which calls the listeners `process.on()` bound.
 * The test runner takes real uncaught failures for itself, so an emitted
 * one is the only kind a unit suite can deliver.
 *
 * A delivery reaches every listener on the process, so it is made only
 * once the process holds no listener for the event but the code under
 * test's: a listener another suite or the runner bound is never called,
 * since it might stop something of its own. And a case that fails before
 * the code under test detaches its listeners must not leave them for the
 * next case, so a suite's teardown removes every listener bound since a
 * snapshot it took before the case.
 */
export class ProcessTerminationListeners
{
    public static readonly displayName: string = "ProcessTerminationListeners";

    private static readonly EVENT_NAMES: readonly TerminationEventName[] = [
        "SIGTERM",
        "SIGINT",
        "SIGHUP",
        "uncaughtException",
        "unhandledRejection",
    ];

    /** A snapshot holding no listener for any event, for a suite's baseline before its first case. */
    public static none(): TerminationListenerSnapshot
    {
        return {
            SIGTERM: [],
            SIGINT: [],
            SIGHUP: [],
            uncaughtException: [],
            unhandledRejection: [],
        };
    }

    /** The listeners bound on the process now, for each termination event. */
    public static current(): TerminationListenerSnapshot
    {
        return {
            SIGTERM: ProcessTerminationListeners.listenersOf("SIGTERM"),
            SIGINT: ProcessTerminationListeners.listenersOf("SIGINT"),
            SIGHUP: ProcessTerminationListeners.listenersOf("SIGHUP"),
            uncaughtException: ProcessTerminationListeners.listenersOf("uncaughtException"),
            unhandledRejection: ProcessTerminationListeners.listenersOf("unhandledRejection"),
        };
    }

    /** Calls `bind`, and hands back what it returned with the listeners it added to the process. */
    public static boundBy<ResultType>(bind: () => ResultType): ListenerBinding<ResultType>
    {
        const before = ProcessTerminationListeners.current();
        const result = bind();
        const after = ProcessTerminationListeners.current();

        return {
            result: result,
            listeners: ProcessTerminationListeners.addedSince(before, after),
        };
    }

    /**
     * Delivers `signalName` through `process.emit()`, refusing when the
     * process holds a listener for it that is not one of `ownListeners`,
     * or none at all, since the delivery would then not reach the code
     * under test alone. `owner` names that code in the refusal.
     */
    public static deliver(signalName: TerminationSignalName, ownListeners: TerminationListenerSnapshot, owner: string): void
    {
        ProcessTerminationListeners.requireOnlyOwnListeners(signalName, ownListeners, owner);

        process.emit(signalName);
    }

    /**
     * Delivers an uncaught failure through `process.emit()`, as the runtime
     * would: `failure` as the thrown value of an `uncaughtException`, or as
     * the rejection reason of an `unhandledRejection`, with a promise
     * rejected with it. Refused as {@link deliver} refuses.
     */
    public static deliverFailure(
        eventName: UncaughtFailureEventName,
        failure: unknown,
        ownListeners: TerminationListenerSnapshot,
        owner: string
    ): void
    {
        ProcessTerminationListeners.requireOnlyOwnListeners(eventName, ownListeners, owner);

        if (eventName === "uncaughtException")
        {
            process.emit("uncaughtException", failure as Error, "uncaughtException");

            return;
        }

        const rejectedPromise = Promise.reject(failure);

        // Observed here, so the runtime does not report this promise as a
        // real unhandled rejection, which would fail the running test: the
        // delivery stands in for the runtime's report, and the listener is
        // handed the promise only to read.
        void Promise.allSettled([rejectedPromise]);
        process.emit("unhandledRejection", failure, rejectedPromise);
    }

    /**
     * Removes every listener bound since `baseline` was taken, for every
     * termination event, leaving the ones it holds.
     */
    public static removeBoundSince(baseline: TerminationListenerSnapshot): void
    {
        const current = ProcessTerminationListeners.current();

        for (const eventName of ProcessTerminationListeners.EVENT_NAMES)
        {
            for (const listener of current[eventName])
            {
                if (baseline[eventName].includes(listener) === false)
                {
                    process.off(eventName, listener);
                }
            }
        }
    }

    private static listenersOf(eventName: TerminationEventName): ProcessEventListener[]
    {
        return process.listeners(eventName) as ProcessEventListener[];
    }

    private static addedSince(before: TerminationListenerSnapshot, after: TerminationListenerSnapshot): TerminationListenerSnapshot
    {
        const added = (eventName: TerminationEventName): readonly ProcessEventListener[] =>
        {
            return after[eventName].filter((listener) => before[eventName].includes(listener) === false);
        };

        return {
            SIGTERM: added("SIGTERM"),
            SIGINT: added("SIGINT"),
            SIGHUP: added("SIGHUP"),
            uncaughtException: added("uncaughtException"),
            unhandledRejection: added("unhandledRejection"),
        };
    }

    private static requireOnlyOwnListeners(
        eventName: TerminationEventName,
        ownListeners: TerminationListenerSnapshot,
        owner: string
    ): void
    {
        const current = ProcessTerminationListeners.current()[eventName];
        const strangers = current.filter((listener) => ownListeners[eventName].includes(listener) === false);

        if (strangers.length > 0 || current.length === 0)
        {
            throw new Error(
                `Refusing to emit ${eventName}: the process holds ${strangers.length} listener(s) ${owner} ` +
                `did not bind, and ${current.length} in all, so the delivery would not reach it alone.`
            );
        }
    }

}
