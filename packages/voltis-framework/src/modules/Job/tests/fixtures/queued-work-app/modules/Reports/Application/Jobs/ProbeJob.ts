import type { JobContext } from "#voltis/modules/Job/JobContext";
import { Job } from "../../../../shared/Application/Jobs/Job";
import { AttemptLedger } from "../Services/AttemptLedger";
import { FixtureBehaviour } from "../Services/FixtureBehaviour";

export type ProbeJobPayload = { readonly label: string } | null;

// A job with no exception handler of its own, whose handle() and failed()
// do what the running case set in FixtureBehaviour. Its dependencies come
// through its constructor and its handle() alike.
export class ProbeJob extends Job<ProbeJobPayload>
{
    public constructor(private readonly ledger: AttemptLedger)
    {
        super();
    }

    public async handle(context: JobContext, ledger: AttemptLedger): Promise<void>
    {
        await FixtureBehaviour.runHandle({
            job: this,
            payload: this.payload,
            context: this.context,
            parameterContext: context,
            constructorLedger: this.ledger,
            parameterLedger: ledger,
            commit: async () => await this.commit(),
        });
    }

    public override async failed(error: unknown): Promise<void>
    {
        await FixtureBehaviour.runFailedHook({ job: this, payload: this.payload, context: this.context, error: error });
    }
}
