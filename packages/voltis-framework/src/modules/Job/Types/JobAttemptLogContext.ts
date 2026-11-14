/**
 * What every line the job runtime logs about one attempt names, beside
 * what the line itself adds: the job, its attempt, where it was queued,
 * and the queue worker running it, or `null` when no worker does, as
 * under the sync driver, which runs a job inside the code that queued it.
 * Never the payload, which can hold personal data.
 */
export type JobAttemptLogContext = {
    readonly job: string;
    readonly jobId: string;
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly queue: string;
    readonly connection: string;
    readonly worker: string | null;
};
