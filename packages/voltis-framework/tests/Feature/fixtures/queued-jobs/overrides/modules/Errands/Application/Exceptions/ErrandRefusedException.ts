// Composed over `minimal-app` as `modules/Errands/Application/Exceptions/ErrandRefusedException.ts`.
import { AppException } from "@voltis/modules/ExceptionHandling/main";

// What RefuseErrandJob throws, so a suite can follow it back to the
// request that queued the job.
export class ErrandRefusedException extends AppException
{
    public static override readonly displayName: string = "ErrandRefusedException";

    public constructor(public readonly key: string)
    {
        super(`The errand '${key}' was refused.`);
        this.name = "ErrandRefusedException";
    }
}
