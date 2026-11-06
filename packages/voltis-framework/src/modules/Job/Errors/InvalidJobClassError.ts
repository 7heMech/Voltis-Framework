import { JobError } from "@voltis/modules/Job/Errors/JobError";
import type { InvalidJobClassReason } from "@voltis/modules/Job/Types/InvalidJobClassReason";

/** Thrown when a class cannot run as a job, naming the class and why. */
export class InvalidJobClassError extends JobError
{
    public static override readonly displayName: string = "InvalidJobClassError";

    public override readonly code = "job-class-invalid" as const;

    public readonly className: string;

    public readonly reason: InvalidJobClassReason;

    public constructor(className: string, reason: InvalidJobClassReason)
    {
        super(InvalidJobClassError.composeMessage(className, reason));
        this.name = "InvalidJobClassError";
        this.className = className;
        this.reason = reason;
    }

    private static composeMessage(className: string, reason: InvalidJobClassReason): string
    {
        switch (reason)
        {
            case "not-a-job":
                return `'${className}' cannot run as a job: it does not extend Job.`;
            case "not-transient":
                return (
                    `'${className}' cannot run as a job: it is bound as a singleton or request-scoped, and a job's ` +
                    "payload and context live on its instance, so each attempt needs a fresh one. Remove the binding."
                );
            case "ambiguous":
                return (
                    `'${className}' cannot run as a job: another class under modules/ or shared/ has the same name, ` +
                    "and a worker could not tell which one to load. Rename one of them."
                );
            case "unexported":
                return (
                    `'${className}' cannot run as a job: its file does not export it, so a production build would ` +
                    `not register it. Declare it as \`export class ${className}\`.`
                );
            case "unscanned":
                return (
                    `'${className}' cannot run as a job: the container knows no such class among those scanned from ` +
                    "modules/ and shared/ (in a production build, among those the build registered), so a worker " +
                    "could not find it again. Declare it in a file under modules/ or shared/."
                );
            case "unreadable-handle-parameters":
                return (
                    `'${className}' cannot run as a job: it inherits a handle() that takes parameters, and the ` +
                    "container reads parameters only off a class's own methods. Declare handle() on the class itself."
                );
        }
    }
}
