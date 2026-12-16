// Composed over `app` as `modules/Zeta/Application/Jobs/SendDigestJob.ts`.
import { Job } from "#voltis/modules/Application/Job";

/** The job the recording modules schedule: it needs nothing. */
export class SendDigestJob extends Job<{ readonly audience: string }>
{
    public async handle(): Promise<void>
    {
        // Never run: the boot only declares it.
    }
}
