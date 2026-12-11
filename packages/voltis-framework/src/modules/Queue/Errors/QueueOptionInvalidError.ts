import type { QueuedWorkKind } from "#voltis/modules/Job/Types/QueuedWorkKind";
import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown when a job, or a queued listener, declares or is queued with an
 * option outside its domain, or with options that contradict each other,
 * whether they came from the call or the class. The mistake surfaces in
 * the code that queued the job, or at boot for a queued listener, the
 * same under every driver.
 */
export class QueueOptionInvalidError extends QueueError
{
    public static override readonly displayName: string = "QueueOptionInvalidError";

    public override readonly code = "queue-option-invalid" as const;

    /** The job's or the listener's class, read minification-safely. */
    public readonly className: string;

    /** Whether the options were a job's or a queued listener's. */
    public readonly kind: QueuedWorkKind;

    public readonly option: string;

    public constructor(
        className: string,
        kind: QueuedWorkKind,
        option: string,
        problemDescription: string,
        options?: { cause?: unknown }
    )
    {
        super(`${QueueOptionInvalidError.describeRefusal(className, kind)}: its '${option}' option ${problemDescription}`, options);
        this.name = "QueueOptionInvalidError";
        this.className = className;
        this.kind = kind;
        this.option = option;
    }

    private static describeRefusal(className: string, kind: QueuedWorkKind): string
    {
        switch (kind)
        {
            case "job":
            case "framework":
                return `Job '${className}' cannot be queued`;
            case "listener":
                return `Listener '${className}' cannot run on the queue`;
        }
    }
}
