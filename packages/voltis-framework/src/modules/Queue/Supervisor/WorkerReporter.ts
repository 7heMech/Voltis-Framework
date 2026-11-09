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

    /** Tells the supervisor this worker is taking jobs, and how long its stop may take. */
    public reportReady(stopBudgetMs: number): void
    {
        if (this.sendToSupervisor === null)
        {
            return;
        }

        try
        {
            this.sendToSupervisor(WorkerMessageProtocol.ready(stopBudgetMs));
        }
        catch (sendError)
        {
            // The channel closed between the check and the send: the
            // supervisor has gone, and the disconnect listener stops this
            // worker.
            log().channel("Queue").warn(
                "The queue worker could not tell its supervisor it is taking jobs, because the supervisor has gone.",
                { reason: sendError instanceof Error ? sendError.message : String(sendError) }
            );
        }
    }

    /**
     * Calls `listener` once the supervisor has gone, so the worker can stop:
     *
     * - With no supervisor, as for a plain `queue:work`, there is none to
     *   lose, and `listener` is never called.
     * - With a supervisor that has already gone, its IPC channel closed
     *   before this was called (while the worker booted, say), `listener`
     *   is called now: the channel's `disconnect` event has fired already,
     *   and will not fire again.
     * - Otherwise `listener` is called when the channel closes, unless
     *   {@link stopListening} is called first.
     *
     * A reporter holds one listener, so a second call throws.
     */
    public onSupervisorGone(listener: () => void): void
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
            listener();

            return;
        }

        const hearSupervisorGone = (): void =>
        {
            this.supervisorGoneListener = null;
            listener();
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
}
