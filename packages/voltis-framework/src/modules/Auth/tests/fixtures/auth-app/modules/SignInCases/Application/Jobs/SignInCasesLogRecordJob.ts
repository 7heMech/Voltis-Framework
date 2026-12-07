import { Job } from "@voltis/modules/Application/Job";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * A job that logs one record and nothing else, for the cases that read
 * which user ids a job's records carry. A job runs in an async context
 * of its own, so a record it logs must carry no user id even when a
 * signed-in request queued it and a sync queue ran it inside that
 * request. The record's message is `RECORD_MESSAGE`, and its context
 * holds the marker the job was queued with, so a case finds its own.
 */
export class SignInCasesLogRecordJob extends Job<{ readonly marker: string }>
{
    public static override readonly displayName: string = "SignInCasesLogRecordJob";

    /** The message of the one record the job logs. */
    public static readonly RECORD_MESSAGE: string = "A job of the sign-in cases logged a record.";

    public async handle(): Promise<void>
    {
        log().channel("SignInCases").info(SignInCasesLogRecordJob.RECORD_MESSAGE, { marker: this.payload.marker });
    }
}
