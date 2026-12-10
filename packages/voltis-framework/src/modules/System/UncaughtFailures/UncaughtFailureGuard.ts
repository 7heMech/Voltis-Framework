import { IsolatedFailure } from "@voltis/modules/Container/Errors/IsolatedFailure";
import { LastResortErrorWriter } from "@voltis/modules/Logging/LastResortErrorWriter";
import { UncaughtFailureOrigin } from "@voltis/modules/System/Enums/UncaughtFailureOrigin";
import { UnhandledRejectionPolicy } from "@voltis/modules/System/Enums/UnhandledRejectionPolicy";
import type {
    UncaughtFailureEventSource,
    UncaughtFailureGuardOptions,
} from "@voltis/modules/System/Types/UncaughtFailureGuardOptions";
import type { UncaughtFailureReporter } from "@voltis/modules/System/UncaughtFailures/UncaughtFailureReporter";

/**
 * Listens for the failures that escape every kernel, and decides what each
 * one means for the process. A failure a kernel never sees is an exception
 * thrown by code the runtime called directly, such as a timer's callback,
 * or a promise that was rejected with nothing awaiting it.
 *
 * - An uncaught exception is a fatal failure. The throw interrupted
 *   whatever was calling that code, so what was left half-done is unknown
 *   and the process cannot be trusted to go on.
 * - An unhandled rejection is a fatal failure under the `Exit` policy.
 *   Under `Log` it is reported, and the process continues: an async
 *   function that threw ended at a clean point.
 * - An `IsolatedFailure` is one the framework had already contained when
 *   it handed it to the runtime. It is reported, and the process
 *   continues.
 *
 * The first fatal failure is reported and handed to the owner, which
 * shuts the process down. Every later one is reported and handed to the
 * owner as a repeat, which ends the process at once.
 *
 * Each record is written in the async context the runtime calls the
 * listener in. For an uncaught exception that is the context of the code
 * that threw, so the record names the request that code ran in, when the
 * logger's request id is on. The owner's callbacks run outside it.
 *
 * The runtime does not hand a rejection to the uncaught-exception
 * listener, so both listeners are bound.
 */
export class UncaughtFailureGuard
{
    public static readonly displayName: string = "UncaughtFailureGuard";

    private readonly eventSource: UncaughtFailureEventSource;
    private readonly reporter: UncaughtFailureReporter;
    private readonly unhandledRejectionPolicy: UnhandledRejectionPolicy;
    private readonly runOutsideFailingContext: (work: () => void) => void;
    private readonly onFatalFailure: () => void;
    private readonly onRepeatedFatalFailure: () => void;

    private isAttached: boolean = false;
    private hasSeenFatalFailure: boolean = false;

    // Held as fields, so detach() removes the very listeners attach() bound.
    private readonly uncaughtExceptionListener = (thrown: unknown): void =>
    {
        this.hearUncaughtException(thrown);
    };

    private readonly unhandledRejectionListener = (rejectionReason: unknown): void =>
    {
        this.hearUnhandledRejection(rejectionReason);
    };

    public constructor(options: UncaughtFailureGuardOptions)
    {
        this.eventSource = options.eventSource;
        this.reporter = options.reporter;
        this.unhandledRejectionPolicy = options.unhandledRejectionPolicy;
        this.runOutsideFailingContext = options.runOutsideFailingContext;
        this.onFatalFailure = options.onFatalFailure;
        this.onRepeatedFatalFailure = options.onRepeatedFatalFailure;
    }

    /** Binds both listeners. Idempotent. */
    public attach(): void
    {
        if (this.isAttached)
        {
            return;
        }

        this.eventSource.on("uncaughtException", this.uncaughtExceptionListener);
        this.eventSource.on("unhandledRejection", this.unhandledRejectionListener);
        this.isAttached = true;
    }

    /**
     * Removes both listeners, after which the runtime's own handling of an
     * uncaught failure applies again. Idempotent.
     */
    public detach(): void
    {
        if (this.isAttached === false)
        {
            return;
        }

        this.eventSource.off("uncaughtException", this.uncaughtExceptionListener);
        this.eventSource.off("unhandledRejection", this.unhandledRejectionListener);
        this.isAttached = false;
    }

    private hearUncaughtException(thrown: unknown): void
    {
        if (IsolatedFailure.isIsolatedFailure(thrown))
        {
            this.reportWithoutThrowing(thrown, () => this.reporter.reportIsolatedFailure(thrown));

            return;
        }

        this.endRunAfterFatalFailure(UncaughtFailureOrigin.UncaughtException, thrown);
    }

    private hearUnhandledRejection(rejectionReason: unknown): void
    {
        if (this.unhandledRejectionPolicy === UnhandledRejectionPolicy.Log)
        {
            this.reportWithoutThrowing(rejectionReason, () => this.reporter.reportUnhandledRejection(rejectionReason));

            return;
        }

        this.endRunAfterFatalFailure(UncaughtFailureOrigin.UnhandledRejection, rejectionReason);
    }

    private endRunAfterFatalFailure(origin: UncaughtFailureOrigin, failure: unknown): void
    {
        // Reported first, and never in the way of the shutdown: a report
        // that threw would otherwise leave a process in an unknown state
        // running on.
        this.reportWithoutThrowing(failure, () => this.reporter.reportFatalFailure(origin, failure));

        const isFirstFatalFailure = this.hasSeenFatalFailure === false;

        this.hasSeenFatalFailure = true;

        // The shutdown that follows must not inherit the failing code's
        // request scope, transaction or log frame: its hooks would then
        // run as that request, and every line it logged would carry that
        // request's id.
        this.runOutsideFailingContext(isFirstFatalFailure ? this.onFatalFailure : this.onRepeatedFatalFailure);
    }

    /**
     * Runs `report`, which is not meant to throw. If it throws all the
     * same, the failure it was reporting and its own failure are written
     * to stderr, since a listener that threw would be a second uncaught
     * exception the runtime handles on its own.
     */
    private reportWithoutThrowing(failure: unknown, report: () => void): void
    {
        try
        {
            report();
        }
        catch (reportingFailure)
        {
            LastResortErrorWriter.write("A failure no handler caught could not be reported", failure);
            LastResortErrorWriter.write("Reporting it failed", reportingFailure);
        }
    }
}
