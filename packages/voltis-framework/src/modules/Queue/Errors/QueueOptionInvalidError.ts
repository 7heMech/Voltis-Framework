import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown when a job is queued with an option outside its domain, or with
 * options that contradict each other, whether they came from the call or the
 * job class. The mistake surfaces in the code that queued the job, the same
 * under every driver.
 */
export class QueueOptionInvalidError extends QueueError
{
    public static override readonly displayName: string = "QueueOptionInvalidError";

    public override readonly code = "queue-option-invalid" as const;

    public readonly jobName: string;

    public readonly option: string;

    public constructor(jobName: string, option: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(`Job '${jobName}' cannot be queued: its '${option}' option ${problemDescription}`, options);
        this.name = "QueueOptionInvalidError";
        this.jobName = jobName;
        this.option = option;
    }
}
