import type { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";

/** A queued auth email's job as a case compares it: the key it is queued under, and the payload it carries. */
export type QueuedAuthMailJob = {
    readonly job: string;
    readonly payload: Readonly<Record<string, unknown>>;
};

/** A queued auth email's row of the jobs table as a case compares it, with the columns a waiting job is queued with. */
export type WaitingAuthMailJobRow = QueuedAuthMailJob & {
    readonly kind: "framework";
    readonly queue: string;
    readonly run_once: boolean;
    readonly max_attempts: number;
};

/**
 * What a queued auth email is stored as in the queue's tables, for the
 * live cases that read those tables: the framework's job that sends it,
 * under the key it is registered by, and the payload that job carries.
 * The payload names which email and the user's id, and nothing secret,
 * since the worker that sends the email makes its link or code, so a
 * case that compares a job with these shapes also pins that nothing
 * else reached the table.
 */
export class QueuedAuthMailJobs
{
    public static readonly displayName: string = "QueuedAuthMailJobs";

    /** The key the queue's tables hold for the framework's job that sends a queued auth email. */
    public static readonly SEND_AUTH_MAIL_JOB_KEY: string = `${FrameworkJobRegistry.KEY_PREFIX}SendAuthMailJob`;

    /** The application's queue an auth email is queued on when its settings name none. */
    public static readonly DEFAULT_QUEUE: string = "default";

    /** The job a queued auth email of `kind` for the user `userId` is stored as, `userId` as the app hands it back. */
    public static jobOf(kind: AuthMailKind, userId: unknown): QueuedAuthMailJob
    {
        return { job: QueuedAuthMailJobs.SEND_AUTH_MAIL_JOB_KEY, payload: { kind: kind, userId: userId } };
    }

    /**
     * The row of the jobs table a queued auth email waits in, carrying
     * `payload`: on the default queue, attempted once and never run a
     * second time, since an auth email is never sent twice.
     */
    public static waitingRowOf(payload: Readonly<Record<string, unknown>>): WaitingAuthMailJobRow
    {
        return {
            job: QueuedAuthMailJobs.SEND_AUTH_MAIL_JOB_KEY,
            kind: "framework",
            queue: QueuedAuthMailJobs.DEFAULT_QUEUE,
            run_once: true,
            max_attempts: 1,
            payload: payload,
        };
    }
}
