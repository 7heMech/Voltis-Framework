import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { SeededRandom } from "#voltis/modules/Testing/Internal/ModelCheck/SeededRandom";

/** What a check is handed for one seed: its random choices, and where it records each step it takes. */
type SeededRun = {
    readonly random: SeededRandom;
    readonly recordStep: (description: string) => void;
};

/**
 * Runs a model check once per seed, from a fixed list, so every run of
 * the suite checks the same sequences. Each run takes random steps
 * against the implementation and a reference model and compares the
 * two, recording each step it takes; when a run fails, the check fails
 * naming the seed and every step taken up to the failure, in order, so
 * the case replays exactly. The original failure is kept as `cause`.
 */
export class SeededModelCheck
{
    public static async run(
        seeds: readonly number[],
        check: (seededRun: SeededRun) => Promise<void> | void
    ): Promise<void>
    {
        if (seeds.length === 0)
        {
            throw new Error("a seeded model check needs at least one seed");
        }

        for (const seed of seeds)
        {
            // Built before the run, so a seed the source refuses fails as
            // that refusal rather than as a failed check.
            const random = new SeededRandom(seed);
            const steps: string[] = [];

            try
            {
                await check({
                    random: random,
                    recordStep: (description) =>
                    {
                        steps.push(description);
                    },
                });
            }
            catch (failure)
            {
                throw new Error(SeededModelCheck.describeFailure(seed, steps, failure), { cause: failure });
            }
        }
    }

    private static describeFailure(seed: number, steps: readonly string[], failure: unknown): string
    {
        const numberedSteps = steps.map((step, index) => `  ${index + 1}. ${step}`);
        const failureMessage = ThrownValueDescriber.messageOf(failure);

        return [
            `the model check failed for seed ${seed} after ${steps.length} step${steps.length === 1 ? "" : "s"}:`,
            ...numberedSteps,
            `failure: ${failureMessage}`,
        ].join("\n");
    }
}
