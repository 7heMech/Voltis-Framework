import type { Duration } from "@voltis/modules/DateTime/Duration";

/**
 * How one attempt ended, every outcome named:
 *
 * - `finished`: `handle()` returned.
 * - `retry`: it failed and attempts remain; try again after `delay`.
 * - `failed`: it failed, and will not be retried: no attempts remain, or a
 *   handler failed it.
 * - `dropped`: it failed, and a handler chose to discard it.
 * - `interrupted`: something outside stopped it, which is no failure of
 *   the job's own, so nothing in its exception chain ran.
 *
 * `unsettledWork` is non-null when the attempt ended while the job's code
 * was still running, after a timeout or an interruption. It settles when
 * that code finishes, and never rejects, so a worker can wait on it for a
 * bounded time and then decide whether to recycle.
 */
export type JobAttemptResult =
    | { readonly outcome: "finished"; readonly durationMs: number }
    | {
        readonly outcome: "retry";
        readonly error: unknown;
        readonly delay: Duration;
        readonly durationMs: number;
        readonly unsettledWork: Promise<unknown> | null;
    }
    | {
        readonly outcome: "failed";
        readonly error: unknown;
        readonly durationMs: number;
        readonly unsettledWork: Promise<unknown> | null;
    }
    | {
        readonly outcome: "dropped";
        readonly error: unknown;
        readonly durationMs: number;
        readonly unsettledWork: Promise<unknown> | null;
    }
    | {
        readonly outcome: "interrupted";
        readonly durationMs: number;
        readonly unsettledWork: Promise<unknown> | null;
    };
