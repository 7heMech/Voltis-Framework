/**
 * The signals a stop is asked for with, which the code under test binds
 * listeners to: `SIGHUP` among them, which a closed terminal sends.
 */
export type TerminationSignalName = "SIGTERM" | "SIGINT" | "SIGHUP";

/** A listener bound on the process with `process.on()`. */
export type ProcessSignalListener = (...listenerArguments: unknown[]) => void;

/** The SIGTERM, SIGINT and SIGHUP listeners bound on the process at one moment, each list in binding order. */
export type SignalListenerSnapshot = Readonly<Record<TerminationSignalName, readonly ProcessSignalListener[]>>;

/** What a binding call returned, with the listeners it bound. */
export type ListenerBinding<ResultType> = {
    readonly result: ResultType;
    readonly listeners: SignalListenerSnapshot;
};

/**
 * Delivers SIGTERM, SIGINT and SIGHUP to the listeners the code under test bound
 * on this process, without a real signal: a unit suite of code that
 * stops on a signal (an application's `onTerminationRequest()`, the queue
 * supervisor's `run()`) binds them, then has a signal delivered through
 * `process.emit()`, which calls the listeners `process.on()` bound.
 *
 * A delivery reaches every listener on the process, so it is made only
 * once the process holds no listener for the signal but the code under
 * test's: a listener another suite or the runner bound is never called,
 * since it might stop something of its own. And a case that fails before
 * the code under test detaches its listeners must not leave them for the
 * next case, so a suite's teardown removes every listener bound since a
 * snapshot it took before the case.
 */
export class ProcessSignalListeners
{
    public static readonly displayName: string = "ProcessSignalListeners";

    private static readonly SIGNAL_NAMES: readonly TerminationSignalName[] = ["SIGTERM", "SIGINT", "SIGHUP"];

    /** The SIGTERM, SIGINT and SIGHUP listeners bound on the process now. */
    public static current(): SignalListenerSnapshot
    {
        return {
            SIGTERM: process.listeners("SIGTERM") as ProcessSignalListener[],
            SIGINT: process.listeners("SIGINT") as ProcessSignalListener[],
            SIGHUP: process.listeners("SIGHUP") as ProcessSignalListener[],
        };
    }

    /** Calls `bind`, and hands back what it returned with the listeners it added to the process. */
    public static boundBy<ResultType>(bind: () => ResultType): ListenerBinding<ResultType>
    {
        const before = ProcessSignalListeners.current();
        const result = bind();
        const after = ProcessSignalListeners.current();

        return {
            result: result,
            listeners: {
                SIGTERM: after.SIGTERM.filter((listener) => before.SIGTERM.includes(listener) === false),
                SIGINT: after.SIGINT.filter((listener) => before.SIGINT.includes(listener) === false),
                SIGHUP: after.SIGHUP.filter((listener) => before.SIGHUP.includes(listener) === false),
            },
        };
    }

    /**
     * Delivers `signalName` through `process.emit()`, refusing when the
     * process holds a listener for it that is not one of `ownListeners`,
     * or none at all, since the delivery would then not reach the code
     * under test alone. `owner` names that code in the refusal.
     */
    public static deliver(signalName: TerminationSignalName, ownListeners: SignalListenerSnapshot, owner: string): void
    {
        const current = ProcessSignalListeners.current()[signalName];
        const strangers = current.filter((listener) => ownListeners[signalName].includes(listener) === false);

        if (strangers.length > 0 || current.length === 0)
        {
            throw new Error(
                `Refusing to emit ${signalName}: the process holds ${strangers.length} listener(s) ${owner} ` +
                `did not bind, and ${current.length} in all, so the delivery would not reach it alone.`
            );
        }

        process.emit(signalName);
    }

    /**
     * Removes every SIGTERM, SIGINT and SIGHUP listener bound since `baseline`
     * was taken, leaving the ones it holds.
     */
    public static removeBoundSince(baseline: SignalListenerSnapshot): void
    {
        const current = ProcessSignalListeners.current();

        for (const signalName of ProcessSignalListeners.SIGNAL_NAMES)
        {
            for (const listener of current[signalName])
            {
                if (baseline[signalName].includes(listener) === false)
                {
                    process.off(signalName, listener);
                }
            }
        }
    }
}
