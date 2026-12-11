import { Job } from "#voltis/modules/Application/Job";
import { AttemptWitness } from "../Services/AttemptWitness";

/** Hands itself, its context and its payload to the step an in-process suite set, then finishes. */
export class WitnessedJob extends Job<{ readonly label: string }>
{
    public async handle(): Promise<void>
    {
        AttemptWitness.saw({ job: this, context: this.context, payload: this.payload });
    }
}
