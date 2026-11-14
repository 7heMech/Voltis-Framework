import type { JobContext } from "@voltis/modules/Job/JobContext";

/** What `WitnessedJob`'s `handle()` hands the step a case set: the job itself, its context and its payload. */
export type WitnessedAttempt = {
    readonly job: object;
    readonly context: JobContext;
    readonly payload: unknown;
};

type WitnessStep = (attempt: WitnessedAttempt) => void;

/**
 * How `WitnessedJob` shows an in-process suite the objects of its attempt:
 * its `handle()` calls the step the suite set, inside the attempt's own
 * frame, so the step can read the attempt's store there too. It keeps
 * only the step, never an attempt, so nothing it holds keeps an
 * attempt's objects alive. A suite resets it after each case.
 */
export class AttemptWitness
{
    private static step: WitnessStep | null = null;

    /** What `WitnessedJob`'s `handle()` does. */
    public static whenHandled(step: WitnessStep): void
    {
        AttemptWitness.step = step;
    }

    public static reset(): void
    {
        AttemptWitness.step = null;
    }

    public static saw(attempt: WitnessedAttempt): void
    {
        AttemptWitness.step?.(attempt);
    }
}
