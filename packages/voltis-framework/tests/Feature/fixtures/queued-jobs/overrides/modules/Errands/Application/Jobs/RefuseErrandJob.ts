// Composed over `minimal-app` as `modules/Errands/Application/Jobs/RefuseErrandJob.ts`.
import { Job } from "../../../../shared/Application/Jobs/Job";
import { ErrandRefusedException } from "../Exceptions/ErrandRefusedException";
import { ErrandScope } from "../Services/ErrandScope";
import { ErrandWitness } from "../Services/ErrandWitness";

// Always fails, and records its failed() hook, which runs once its one
// attempt has failed.
export class RefuseErrandJob extends Job<{ readonly key: string }>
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
        throw new ErrandRefusedException(this.payload.key);
    }

    public override async failed(error: unknown): Promise<void>
    {
        this.witness.record({
            ranAs: "failed-hook",
            key: this.payload.key,
            scopeId: this.scope.scopeId,
            detail: { errorName: error instanceof Error ? error.name : typeof error },
        });
    }
}
