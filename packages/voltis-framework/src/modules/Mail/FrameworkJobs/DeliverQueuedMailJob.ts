import { Job } from "#voltis/modules/Application/Job";
import type { JobExceptionHandlerConstructor } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { QueuedMailExceptionHandler } from "#voltis/modules/Mail/FrameworkJobs/QueuedMailExceptionHandler";
import type { MailDispatcher } from "#voltis/modules/Mail/Internal/MailDispatcher";
import type { QueuedMailData } from "#voltis/modules/Mail/Types/QueuedMailData";

/**
 * One of the framework's own jobs: it builds and sends a mail that was
 * queued with `queue()`, for a mail that asked for more than one attempt.
 * A mail with one attempt is carried by `DeliverQueuedMailOnceJob`.
 *
 * The queue stores the mail as its class and props, or as an inline
 * mail's subject and text. Each attempt builds the mail afresh in its
 * own scope, so the mail class gets its dependencies there, a link is
 * made when the mail is sent, and the attempt's abort signal stops a send
 * that runs past its time.
 *
 * It goes on a queue of the application's, never the framework's own,
 * so the workers the application runs for its queues send its mail.
 *
 * With more than one attempt a mail can arrive twice: a worker can be
 * lost, or an attempt pass its timeout, just after the mail server took
 * the mail and before that was recorded, and the mail is then sent again.
 */
export class DeliverQueuedMailJob extends Job<QueuedMailData>
{
    public static override readonly displayName: string = "DeliverQueuedMailJob";

    public static override readonly exceptionHandler: JobExceptionHandlerConstructor = QueuedMailExceptionHandler;

    public constructor(private readonly dispatcher: MailDispatcher)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        await this.dispatcher.deliverQueuedMail(this.payload, {
            number: this.context.attempt,
            signal: this.context.signal,
        });
    }

    /**
     * Reports the mail as failed, once it will not be tried again. It
     * runs on a fresh instance that holds only what was queued, so the
     * report names the mail class and has no subject.
     */
    public override async failed(error: unknown): Promise<void>
    {
        await this.dispatcher.reportQueuedMailFailure(this.payload, error, this.context.attempt, this.context.jobId);
    }
}
