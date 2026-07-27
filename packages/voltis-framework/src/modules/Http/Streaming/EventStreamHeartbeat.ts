/**
 * Schedules SSE heartbeat comment frames on a fixed interval. A
 * deliberately minimal scheduler: no policy lives here — the frame write
 * (and its failure handling — a throwing write means the connection is
 * dead) belongs to `StreamedResponseBody`, which passes it in as the tick
 * callback and owns clearing the timer on every terminal stream state.
 *
 * A live `setInterval` is the one resource in this subsystem that
 * outlives everything if not cleared — it pins its closure and the event
 * loop forever — so `stop()` is called from every terminal transition
 * (close, cancel, error, heartbeat failure) and is idempotent.
 */
export class EventStreamHeartbeat
{
    public static readonly displayName: string = "EventStreamHeartbeat";

    private readonly intervalMs: number;
    private readonly writeFrame: () => void;
    private timer: ReturnType<typeof setInterval> | null;

    public constructor(intervalMs: number, writeFrame: () => void)
    {
        this.intervalMs = intervalMs;
        this.writeFrame = writeFrame;
        this.timer = null;
    }

    /**
     * Begin ticking. Called by the engine when the stream actually starts
     * flowing (first pull) — never at response-arm time, so a discarded
     * body can never have scheduled a timer. A non-positive interval means
     * heartbeats are disabled; `start()` is then a no-op.
     */
    public start(): void
    {
        if (this.intervalMs <= 0 || this.timer !== null)
        {
            return;
        }

        this.timer = setInterval(this.writeFrame, this.intervalMs);
    }

    public stop(): void
    {
        if (this.timer === null)
        {
            return;
        }

        clearInterval(this.timer);
        this.timer = null;
    }

    /**
     * Whether the interval is currently armed — true only between
     * `start()` and `stop()`. The observable half of the contract above:
     * every terminal stream transition promises to clear the timer, and
     * this is what lets that be verified rather than assumed.
     */
    public get isRunning(): boolean
    {
        return this.timer !== null;
    }
}
