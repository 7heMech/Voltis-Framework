import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown by `Application.boot()` when it is called on a queue worker's lease
 * thread. The thread re-runs the entry file that started the worker, and
 * that file must hand the thread over before it boots anything; an entry
 * that boots without doing so would load every module a second time, and
 * could start a second HTTP server, inside the worker.
 *
 * It is thrown on the lease thread, so the worker sees only its message:
 * `LeaseThreadStartError` carries it to the terminal and the logs, and the
 * worker takes no job.
 */
export class LeaseThreadBootRefusedError extends QueueError
{
    public static override readonly displayName: string = "LeaseThreadBootRefusedError";

    public override readonly code = "queue-lease-thread-boot-refused" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "A queue worker's lease thread tried to boot the application, and was refused. The thread re-runs " +
            "the entry file that started the worker, and that file must hand the thread over before it boots " +
            "anything; otherwise the thread would load every module again, and could start a second HTTP " +
            "server. Call `app.runFromCommandLine()` from the entry file, or start the worker with " +
            "`bun voltis queue:work`: both hand the thread over first.",
            options
        );
        this.name = "LeaseThreadBootRefusedError";
    }
}
