import { JobError } from "#voltis/modules/Job/Errors/JobError";
import type { InvalidJobClassReason } from "#voltis/modules/Job/Types/InvalidJobClassReason";
import type { QueuedClassRole } from "#voltis/modules/Job/Types/QueuedClassRole";

/**
 * Thrown when a class cannot take part in queued work — as a job, a
 * queued listener, or the class of an event queued for one — naming the
 * class, its part and why.
 */
export class InvalidJobClassError extends JobError
{
    public static override readonly displayName: string = "InvalidJobClassError";

    public override readonly code = "job-class-invalid" as const;

    public readonly className: string;

    public readonly reason: InvalidJobClassReason;

    /** The part the class was to play: a job, a queued listener, or an event queued for one. */
    public readonly role: QueuedClassRole;

    public constructor(className: string, reason: InvalidJobClassReason, role: QueuedClassRole, options?: { cause?: unknown })
    {
        super(InvalidJobClassError.composeMessage(className, reason, role), options);
        this.name = "InvalidJobClassError";
        this.className = className;
        this.reason = reason;
        this.role = role;
    }

    private static composeMessage(className: string, reason: InvalidJobClassReason, role: QueuedClassRole): string
    {
        const refusal = `'${className}' ${InvalidJobClassError.describeRole(role)}`;

        switch (reason)
        {
            case "not-a-job":
                return `${refusal}: it does not extend Job.`;
            case "not-a-listener":
                return `${refusal}: it does not extend Listener, or declares no handle() method.`;
            case "not-an-event":
                return `${refusal}: it is not an application event, and only an application event is queued for a listener.`;
            case "not-transient":
                return (
                    `${refusal}: it is bound as a singleton or request-scoped, and a job's payload and context live ` +
                    "on its instance, so each attempt needs a fresh one. Remove the binding."
                );
            case "ambiguous":
                return (
                    `${refusal}: another class under modules/ or shared/ has the same name, and a worker could not ` +
                    "tell which one to load. Rename one of them."
                );
            case "unexported":
                return (
                    `${refusal}: its file does not export it, so a production build would not register it. Declare ` +
                    `it as \`export class ${className}\`.`
                );
            case "unscanned":
                return (
                    `${refusal}: the container knows no such class among those scanned from modules/ and shared/ ` +
                    "(in a production build, among those the build registered), so a worker could not find it " +
                    "again. Declare it in a file under modules/ or shared/."
                );
            case "unreadable-handle-parameters":
                return (
                    `${refusal}: it inherits a handle() that takes parameters, and the container reads parameters ` +
                    "only off a class's own methods. Declare handle() on the class itself."
                );
            case "framework-handle-parameters":
                return (
                    `${refusal}: it is one of the framework's own jobs, whose class the container does not scan, so ` +
                    "no parameters can be injected into its handle(). Take its dependencies through its constructor, " +
                    "from the factory it is registered with, and declare handle() with no parameters."
                );
            case "not-a-framework-job":
                return (
                    `${refusal}: it was queued as one of the framework's own jobs, and it is not registered as ` +
                    "one. A framework module registers each of its jobs with the framework job registry."
                );
        }
    }

    private static describeRole(role: QueuedClassRole): string
    {
        switch (role)
        {
            case "job":
                return "cannot run as a job";
            case "listener":
                return "cannot run as a queued listener";
            case "event":
                return "cannot be queued for a listener";
        }
    }
}
