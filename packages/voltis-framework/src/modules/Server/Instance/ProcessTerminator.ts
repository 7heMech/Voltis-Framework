import type { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";

/** How a process asked to stop ended, or why it could not be stopped. */
export type TerminationOutcome =
    /** SIGTERM found no such process: it had already exited. */
    | { readonly outcome: "already-gone" }
    | { readonly outcome: "exited"; readonly forced: boolean; readonly waitedMs: number }
    /** It outlived SIGTERM's wait, and SIGKILL was not allowed. */
    | { readonly outcome: "kill-withheld"; readonly waitedMs: number }
    | { readonly outcome: "survived-kill"; readonly waitedMs: number }
    | { readonly outcome: "unsignallable"; readonly reason: string };

export type TerminationOptions = {
    /** How long the process may take to exit after SIGTERM before SIGKILL follows. */
    readonly gracefulWaitMs: number;

    /**
     * Whether SIGKILL may follow an expired wait. False when nothing proves
     * the pid still belongs to the process it was recorded for: pids are
     * reused, so such a process gets SIGTERM only.
     */
    readonly mayForceKill: boolean;
};

/**
 * Stops one process by its pid: SIGTERM, a bounded wait for it to exit,
 * then SIGKILL when that is allowed, and a short wait for that to take.
 * Liveness is always judged against the process itself, never against
 * the files it recorded, since a stopping process may remove its own
 * files before it exits.
 */
export class ProcessTerminator
{
    public static readonly displayName: string = "ProcessTerminator";

    /** How long a SIGKILLed process may take to disappear. */
    public static readonly FORCED_KILL_WAIT_MS: number = 2_000;

    private static readonly LIVENESS_POLL_INTERVAL_MS: number = 150;

    public constructor(private readonly signaller: ProcessSignaller) {}

    public async terminate(pid: number, options: TerminationOptions): Promise<TerminationOutcome>
    {
        try
        {
            if (this.signaller.terminate(pid) === false)
            {
                return { outcome: "already-gone" };
            }
        }
        catch (signalError)
        {
            return { outcome: "unsignallable", reason: ProcessTerminator.describeFailure(signalError) };
        }

        const gracefulWait = await this.waitUntilGone(pid, options.gracefulWaitMs);

        if (gracefulWait.isGone)
        {
            return { outcome: "exited", forced: false, waitedMs: gracefulWait.elapsedMs };
        }

        if (options.mayForceKill === false)
        {
            return { outcome: "kill-withheld", waitedMs: gracefulWait.elapsedMs };
        }

        let isKillDelivered: boolean;

        try
        {
            isKillDelivered = this.signaller.kill(pid);
        }
        catch (killError)
        {
            return { outcome: "unsignallable", reason: ProcessTerminator.describeFailure(killError) };
        }

        // SIGKILL found no such process: it exited on its own, just as the
        // graceful wait ran out, so it was never forced.
        if (isKillDelivered === false)
        {
            return { outcome: "exited", forced: false, waitedMs: gracefulWait.elapsedMs };
        }

        const forcedWait = await this.waitUntilGone(pid, ProcessTerminator.FORCED_KILL_WAIT_MS);
        const waitedMs = gracefulWait.elapsedMs + forcedWait.elapsedMs;

        return forcedWait.isGone
            ? { outcome: "exited", forced: true, waitedMs: waitedMs }
            : { outcome: "survived-kill", waitedMs: waitedMs };
    }

    /** Polls the pid until it is gone or `budgetMs` has passed, whichever comes first. */
    public async waitUntilGone(pid: number, budgetMs: number): Promise<{ readonly isGone: boolean; readonly elapsedMs: number }>
    {
        const startedAtMs = performance.now();

        for (;;)
        {
            if (this.signaller.isAlive(pid) === false)
            {
                return { isGone: true, elapsedMs: Math.round(performance.now() - startedAtMs) };
            }

            const elapsedMs = performance.now() - startedAtMs;

            if (elapsedMs >= budgetMs)
            {
                return { isGone: false, elapsedMs: Math.round(elapsedMs) };
            }

            await Bun.sleep(Math.min(ProcessTerminator.LIVENESS_POLL_INTERVAL_MS, budgetMs - elapsedMs));
        }
    }

    private static describeFailure(failure: unknown): string
    {
        return ThrownValueDescriber.messageOf(failure);
    }
}
