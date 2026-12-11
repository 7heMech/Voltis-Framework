// Composed over `queue-live-app` as `modules/Hist/Application/Jobs/HistDigestJob.ts`.
import { Job } from "#voltis/modules/Application/Job";

/** The job `HistModule` schedules. No case runs it: `queue:stats` only lists its entries. */
export class HistDigestJob extends Job<{ readonly audience: string }>
{
    public async handle(): Promise<void>
    {
        // Never run: the history commands only read the schedule.
    }
}
