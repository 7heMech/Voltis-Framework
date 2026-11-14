import type { Instant } from "@voltis/modules/DateTime/Instant";

export type JobContextOptions = {
    readonly jobName: string;
    readonly jobId: string;
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly queue: string;
    readonly connection: string;
    readonly queuedAt: Instant;
    readonly signal: AbortSignal;
    readonly previousErrorMessage: string | null;
};

/**
 * The per-attempt context for the job channel, the sibling of the HTTP
 * layer's `Context` and the console's `CommandContext`. A job reads it as
 * `this.context`, or declares a `JobContext` parameter on `handle()`, and
 * job exception handlers receive it.
 */
export class JobContext
{
    public static readonly displayName: string = "JobContext";

    /**
     * The job's class name, as its source declares it, so it survives
     * minification.
     */
    public readonly jobName: string;

    public readonly jobId: string;

    /** This attempt's number, the first being 1. */
    public readonly attempt: number;

    public readonly maxAttempts: number;

    public readonly queue: string;

    public readonly connection: string;

    /**
     * When the job was queued, the same on every attempt, so a job can tell
     * whether its work has gone stale. A job with a `delay` was queued before
     * its delay began, so this says how old the work is, not how long it
     * waited for a worker.
     */
    public readonly queuedAt: Instant;

    /**
     * Fires when this attempt should stop: it passed its timeout, a
     * draining worker's time ran out or its worker was told to stop at
     * once, or its worker lost the job's lease, so another worker may run
     * it. Nothing on this thread can interrupt
     * running code, so a long job passes this to whatever it awaits, or
     * checks it.
     */
    public readonly signal: AbortSignal;

    /** Why the previous attempt failed, or `null` on a first attempt. */
    public readonly previousErrorMessage: string | null;

    private readonly stateMap: Map<string, unknown> = new Map();

    public constructor(options: JobContextOptions)
    {
        this.jobName = options.jobName;
        this.jobId = options.jobId;
        this.attempt = options.attempt;
        this.maxAttempts = options.maxAttempts;
        this.queue = options.queue;
        this.connection = options.connection;
        this.queuedAt = options.queuedAt;
        this.signal = options.signal;
        this.previousErrorMessage = options.previousErrorMessage;
    }

    /** Per-attempt state, shared by the job and its exception handlers. */
    public get state(): Map<string, unknown>
    {
        return this.stateMap;
    }

    public set<StateType>(key: string, value: StateType): void
    {
        this.stateMap.set(key, value);
    }

    public get<StateType>(key: string): StateType | undefined
    {
        return this.stateMap.get(key) as StateType | undefined;
    }

    public has(key: string): boolean
    {
        return this.stateMap.has(key);
    }

    public delete(key: string): boolean
    {
        return this.stateMap.delete(key);
    }
}
