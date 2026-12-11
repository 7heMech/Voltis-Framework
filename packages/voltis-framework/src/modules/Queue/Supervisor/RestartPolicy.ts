import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import type { WorkerProcessExit } from "#voltis/modules/Queue/Supervisor/WorkerSpawner";

/** What the supervisor does about a worker that exited while it is not stopping. */
export type RestartDecision =
    /** A planned recycle (`--max-jobs`, `--max-seconds`, a job that outlived its timeout): replace it now. */
    | { readonly action: "replace-now" }
    /** A crash: start its replacement once the backoff has passed. */
    | { readonly action: "restart-after"; readonly delayMs: number }
    /** The slot's first worker never reported ready, so `queue:start` fails. */
    | { readonly action: "fail-start" };

/**
 * When one of the supervisor's slots gets a new worker, in two phases.
 *
 * Before the slot's first worker reports ready, any exit fails the start:
 * `queue:start` is all or nothing, so a deploy that cannot boot fails
 * loudly there. After it, a slot is never abandoned:
 *
 * - a worker that reported ready and exits with code 0 recycled as
 *   planned, and is replaced at once;
 * - any other exit, a signal included, is a crash, and the replacement
 *   waits a backoff that starts at {@link FIRST_RESTART_DELAY_MS} and
 *   doubles to {@link MAXIMUM_RESTART_DELAY_MS}, then stays there, so a
 *   worker failing through a database outage is retried once a minute,
 *   never in a tight loop, and recovers once the outage ends.
 *
 * A worker that ran for {@link STABLE_AFTER_MS} before it exited resets the
 * backoff, so a crash after a long healthy run restarts quickly. One
 * policy serves one slot.
 */
export class RestartPolicy
{
    public static readonly displayName: string = "RestartPolicy";

    public static readonly FIRST_RESTART_DELAY_MS: number = 1_000;
    public static readonly MAXIMUM_RESTART_DELAY_MS: number = 60_000;
    public static readonly STABLE_AFTER_MS: number = 30_000;

    private readonly backoff: Backoff = Backoff.exponential({
        from: Duration.ofMilliseconds(RestartPolicy.FIRST_RESTART_DELAY_MS),
        upTo: Duration.ofMilliseconds(RestartPolicy.MAXIMUM_RESTART_DELAY_MS),
    });

    private hasEverBeenReady: boolean = false;
    private consecutiveCrashes: number = 0;

    /** When the slot's current worker reported ready, or `null` while it has not. */
    private currentWorkerReadyAtMs: number | null = null;

    public constructor(private readonly nowMs: () => number = () => performance.now()) {}

    /** Whether the slot's first worker has reported ready, so it is past the start. */
    public get isPastStart(): boolean
    {
        return this.hasEverBeenReady;
    }

    /** A new worker was started in the slot. */
    public recordStarted(): void
    {
        this.currentWorkerReadyAtMs = null;
    }

    /** The slot's current worker reported that it is taking jobs. */
    public recordReady(): void
    {
        this.hasEverBeenReady = true;
        this.currentWorkerReadyAtMs = this.nowMs();
    }

    public decideAfterExit(exit: WorkerProcessExit): RestartDecision
    {
        if (this.hasEverBeenReady === false)
        {
            return { action: "fail-start" };
        }

        const readyAtMs = this.currentWorkerReadyAtMs;

        this.currentWorkerReadyAtMs = null;

        if (readyAtMs !== null && this.nowMs() - readyAtMs >= RestartPolicy.STABLE_AFTER_MS)
        {
            this.consecutiveCrashes = 0;
        }

        // Only a worker that reported ready has taken jobs, which is what a
        // planned recycle follows, so an exit 0 before that is a crash.
        if (readyAtMs !== null && exit.code === 0 && exit.signal === null)
        {
            return { action: "replace-now" };
        }

        this.consecutiveCrashes += 1;

        return {
            action: "restart-after",
            delayMs: this.backoff.delayForAttempt(this.consecutiveCrashes).toMilliseconds(),
        };
    }
}
