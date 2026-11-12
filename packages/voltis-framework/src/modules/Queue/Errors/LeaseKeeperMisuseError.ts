import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";
import type {
    LeaseKeeperIdleThreadState,
    LeaseKeeperMisuse,
    LeaseKeeperMisuseReason,
} from "@voltis/modules/Queue/Types/LeaseKeeperMisuse";

/**
 * Thrown when the queue worker asks its lease keeper for something the
 * keeper's rules forbid, such as keeping two jobs' leases at once. Only the
 * queue worker drives the lease keeper, so an application never causes it,
 * and the message says so: someone who meets it should report it rather
 * than look for a mistake in their own code. Each message says what was
 * asked, what state the keeper was in, why that is refused, and what was
 * left undone.
 */
export class LeaseKeeperMisuseError extends QueueError
{
    public static override readonly displayName: string = "LeaseKeeperMisuseError";

    public override readonly code = "queue-lease-keeper-misuse" as const;

    /** Ends every message, since only the framework's own worker calls the keeper. */
    private static readonly REPORT_REQUEST: string =
        "This is a bug in Voltis itself, not in your application, so there is nothing to change in your code. " +
        "Please report it to the Voltis maintainers, with this message.";

    public readonly reason: LeaseKeeperMisuseReason;

    public constructor(misuse: LeaseKeeperMisuse, options?: { cause?: unknown })
    {
        super(`${LeaseKeeperMisuseError.describe(misuse)} ${LeaseKeeperMisuseError.REPORT_REQUEST}`, options);
        this.name = "LeaseKeeperMisuseError";
        this.reason = misuse.reason;
    }

    private static describeIdleThread(threadState: LeaseKeeperIdleThreadState): string
    {
        switch (threadState)
        {
            case "not-started":
                return "had not been started yet.";
            case "starting":
                return "was still starting, and had not yet reported that it was ready.";
            case "start-failed":
                return "had failed to start.";
            case "closed":
                return "had already been closed, because the worker is stopping.";
        }
    }

    private static describe(misuse: LeaseKeeperMisuse): string
    {
        switch (misuse.reason)
        {
            case "thread-started-twice":
                return (
                    "The queue worker asked its lease keeper to start the lease thread a second time. A worker " +
                    "has one lease thread for its whole life, which renews the running job's lease, and this " +
                    "worker's has already been started, so a second thread was not started."
                );
            case "thread-start-after-failure":
                return (
                    "The queue worker asked its lease keeper to start the lease thread again, after its first start " +
                    `had failed: ${misuse.startFailure} A worker whose lease thread cannot start takes no job and ` +
                    "stops, so the thread was not started again."
                );
            case "thread-start-after-close":
                return (
                    "The queue worker asked its lease keeper to start the lease thread after the keeper had been " +
                    "closed, with no thread started before it. A worker closes its lease keeper only as it stops, " +
                    "so no thread was started."
                );
            case "second-lease":
                return (
                    `The queue worker asked its lease keeper to keep the lease on job '${misuse.requestedJobName}' ` +
                    `(${misuse.requestedJobId}) while it was still keeping the lease on job '${misuse.keptJobId}'. ` +
                    "A worker runs one job at a time, so it keeps one lease at a time: keeping both would leave the " +
                    "first job's lease being renewed after that job had settled. The second job was not run, and " +
                    "its lease will lapse, so another worker can take it."
                );
            case "thread-not-running":
                return misuse.request === "keep-lease"
                    ? (
                        `The queue worker asked its lease keeper to keep the lease on job '${misuse.requestedJobName}' ` +
                        `(${misuse.requestedJobId}), but the lease thread ` +
                        `${LeaseKeeperMisuseError.describeIdleThread(misuse.threadState)} Only that thread can keep a ` +
                        "lease while a job blocks the worker's main thread, so the job was not run, and its lease " +
                        "will lapse, so another worker can take it."
                    )
                    : (
                        "The queue worker asked its lease keeper to enforce a deadline while it waits for code from " +
                        `job '${misuse.requestedJobName}' (${misuse.requestedJobId}) that kept running after its ` +
                        `attempt ended, but the lease thread ${LeaseKeeperMisuseError.describeIdleThread(misuse.threadState)} ` +
                        "Only that thread can enforce a deadline while the worker's main thread is blocked, so the " +
                        "wait was not started."
                    );
            case "deadline-while-lease-kept":
                return (
                    "The queue worker asked its lease thread to enforce a deadline while it waits for code from job " +
                    `'${misuse.requestedJobName}' (${misuse.requestedJobId}) that kept running after its attempt ` +
                    `ended, but the thread is still keeping the lease on job '${misuse.keptJobId}'. That deadline is ` +
                    "only for the wait after a job has settled and its lease has been let go: while a lease is kept, " +
                    "its deadline is set through the lease, and a second one beside it would leave the thread " +
                    "enforcing two deadlines at once. The wait was not started."
                );
        }
    }
}
