import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { DEFAULT_SHUTDOWN_TIMEOUT_MS } from "@voltis/modules/System/Config/ShutdownConfig";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * How long a worker may take to stop once it is asked to: its drain
 * (`worker.drainTimeout`), the application shutdown that follows
 * (`app.shutdown.timeoutMs`), and a buffer for the exit itself. Each
 * worker reports its own when it is ready. A stopping supervisor waits up
 * to the longest of its workers' budgets before it force-kills the ones
 * still running, and records that wait, plus the wait for a kill, as its
 * own stop budget, which `queue:stop` reads.
 */
export class WorkerStopBudget
{
    public static readonly displayName: string = "WorkerStopBudget";

    /** Head-room beyond the drain and the shutdown, for the exit itself. */
    public static readonly BUFFER_MS: number = 5_000;

    /**
     * The longest budget there is: the longest wait one timer can arm, since
     * the supervisor waits out each worker's stop through one.
     */
    public static readonly MAXIMUM_MS: number = PromiseSettlement.MAX_WINDOW_MS;

    /**
     * A worker's budget before it has reported its own: the default drain,
     * the default shutdown ceiling and the buffer.
     */
    public static readonly FALLBACK_MS: number =
        QueueSettings.DEFAULT_DRAIN_TIMEOUT_MS + DEFAULT_SHUTDOWN_TIMEOUT_MS + WorkerStopBudget.BUFFER_MS;

    /** The budget for a worker with this drain and this shutdown ceiling, at most {@link MAXIMUM_MS}. */
    public static of(drainTimeoutMs: number, shutdownTimeoutMs: number): number
    {
        return Math.min(drainTimeoutMs + shutdownTimeoutMs + WorkerStopBudget.BUFFER_MS, WorkerStopBudget.MAXIMUM_MS);
    }

    /** Whether a value read from outside the process is a budget this class could have produced. */
    public static isWithinDomain(value: unknown): value is number
    {
        return typeof value === "number"
            && Number.isSafeInteger(value)
            && value >= 1
            && value <= WorkerStopBudget.MAXIMUM_MS;
    }
}
