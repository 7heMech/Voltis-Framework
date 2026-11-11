import type { JobContext } from "@voltis/modules/Job/JobContext";
import { Job } from "../../../../shared/Application/Jobs/Job";
import { AttemptLedger } from "../Services/AttemptLedger";
import { FixtureBehaviour } from "../Services/FixtureBehaviour";
import { OwnJobExceptionHandler } from "./Exceptions/OwnJobExceptionHandler";

// A job with an exception handler of its own, which gets the first chance
// at its failures. Its handle() does what the running case set in
// FixtureBehaviour, and is declared on the class itself, since the container reads a
// method's parameters only off the class that declares it.
export class SelfHandledJob extends Job<null>
{
    public static override readonly exceptionHandler = OwnJobExceptionHandler;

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
}
