import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { WorkerMessageProtocol } from "@voltis/modules/Queue/Supervisor/WorkerMessageProtocol";
import type { WorkerMessage } from "@voltis/modules/Queue/Supervisor/Types/WorkerMessage";

/**
 * A worker's side of its supervisor: it reports that it is taking jobs,
 * and hears when the supervisor has gone. A process started with no IPC
 * channel, as a plain `queue:work` is, has no supervisor, so every method
 * then does nothing.
 *
 * A worker whose supervisor has gone (killed, or crashed) treats that as
 * a request to stop: nothing would replace it once it recycled, and
 * nothing would stop it when the others are stopped.
 *
 * Under Bun 1.4.2, `process.connected` turns false when the supervisor
 * dies only while a `disconnect` listener is registered; with none, it
 * stays true, and a dead supervisor's channel reads as open. The listener
 * {@link onSupervisorGone} adds is that listener, so `queue:work` adds it
 * before the worker can report ready, and {@link reportReady}'s check of
 * the channel depends on it.
 */
export class WorkerReporter
{
    public static readonly displayName: string = "WorkerReporter";

    /** The listener {@link onSupervisorGone} added, or `null` while none is waiting. */
    private supervisorGoneListener: (() => void) | null = null;

    private constructor(private readonly sendToSupervisor: ((message: WorkerMessage) => void) | null) {}

    /** The reporter for this process, which talks to a supervisor only when there is one. */
    public static forCurrentProcess(): WorkerReporter
    {
        if (typeof process.send !== "function")
        {
            return new WorkerReporter(null);
        }

        return new WorkerReporter((message) =>
        {
            process.send?.(message);
        });
    }

    /** Whether this process was started by a supervisor, with an IPC channel to it. */
    public get isSupervised(): boolean
    {
        return this.sendToSupervisor !== null;
    }

    /**
     * Tells the supervisor this worker is taking jobs, and how long its stop
     * may take. A closed IPC channel means the supervisor has gone, whether
     * it closed before the send or during it: that is logged here, and the
     * listener {@link onSupervisorGone} added stops the worker and logs that
     * it stops. A send that fails with the channel still open is a different
     * failure, and is logged as an error.
     */
    public reportReady(stopBudgetMs: number): void
    {
        if (this.sendToSupervisor === null)
        {
            return;
        }

        if (WorkerReporter.isChannelOpen() === false)
        {
            WorkerReporter.reportSupervisorGoneBeforeReady(null);

            return;
        }

        try
        {
            this.sendToSupervisor(WorkerMessageProtocol.ready(stopBudgetMs));
        }
        catch (sendError)
        {
            if (WorkerReporter.isChannelOpen() === false)
            {
                WorkerReporter.reportSupervisorGoneBeforeReady(sendError);

                return;
            }

            log().channel("Queue").error(
                "The queue worker could not tell its supervisor it is taking jobs, though the channel to the " +
                "supervisor is open. The supervisor keeps counting this worker as starting, as `queue:status` shows, " +
                "so a `queue:start` waiting for it times out.",
                { reason: WorkerReporter.describeFailure(sendError) }
            );
        }
    }

    /**
     * Calls `stopWorker` once the supervisor has gone:
     *
     * - With no supervisor, as for a plain `queue:work`, there is none to
     *   lose, and `stopWorker` is never called.
     * - With a supervisor that has already gone, its IPC channel closed
     *   before this was called (while the worker booted, say), `stopWorker`
     *   is called now: the channel's `disconnect` event has fired already,
     *   and will not fire again.
     * - Otherwise `stopWorker` is called when the channel closes, unless
     *   {@link stopListening} is called first.
     *
     * A reporter holds one listener, so a second call throws.
     */
    public onSupervisorGone(stopWorker: () => void): void
    {
        if (this.isSupervised === false)
        {
            return;
        }

        if (this.supervisorGoneListener !== null)
        {
            throw new Error("A worker reporter listens for its supervisor going once.");
        }

        if (process.connected === false)
        {
            stopWorker();

            return;
        }

        const hearSupervisorGone = (): void =>
        {
            this.supervisorGoneListener = null;
            stopWorker();
        };

        this.supervisorGoneListener = hearSupervisorGone;
        process.once("disconnect", hearSupervisorGone);
    }

    /** Stops listening for the supervisor going. Idempotent, and does nothing when nothing is listening. */
    public stopListening(): void
    {
        if (this.supervisorGoneListener === null)
        {
            return;
        }

        process.off("disconnect", this.supervisorGoneListener);
        this.supervisorGoneListener = null;
    }

    /**
     * Logs that the supervisor had gone before this worker could report it
     * is taking jobs. `sendError` is what the send threw when the channel
     * closed during it, or `null` when it was closed before.
     */
    private static reportSupervisorGoneBeforeReady(sendError: unknown): void
    {
        log().channel("Queue").info(
            "The queue worker did not tell its supervisor it is taking jobs, because the supervisor has gone: " +
            "the channel to it is closed.",
            sendError === null ? {} : { reason: WorkerReporter.describeFailure(sendError) }
        );
    }

    /**
     * Whether the IPC channel to the supervisor is open, read afresh each
     * time, since a send can close it.
     */
    private static isChannelOpen(): boolean
    {
        return process.connected;
    }

    private static describeFailure(failure: unknown): string
    {
        return ThrownValueDescriber.messageOf(failure);
    }
}
