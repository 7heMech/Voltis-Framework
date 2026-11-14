// Composed over `minimal-app` as `modules/Errands/Application/Jobs/RunErrandJob.ts`.
import { Job } from "../../../../shared/Application/Jobs/Job";
import { ErrandScope } from "../Services/ErrandScope";
import { ErrandWitness } from "../Services/ErrandWitness";

// Records that it ran, with the request-scoped service it was given and
// the facts of its attempt, so a suite can tell its scope from the
// request's.
export class RunErrandJob extends Job<{ readonly key: string }>
{
    public constructor(
        private readonly scope: ErrandScope,
        private readonly witness: ErrandWitness
    )
    {
        super();
    }

    public handle(): void
    {
        this.witness.record({
            ranAs: "job",
            key: this.payload.key,
            scopeId: this.scope.scopeId,
            detail: {
                jobId: this.context.jobId,
                attempt: this.context.attempt,
                connection: this.context.connection,
                queue: this.context.queue,
            },
        });
    }
}
