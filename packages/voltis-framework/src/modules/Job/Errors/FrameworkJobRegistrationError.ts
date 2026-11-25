import { JobError } from "@voltis/modules/Job/Errors/JobError";
import type { FrameworkJobRegistrationReason } from "@voltis/modules/Job/Types/FrameworkJobRegistrationReason";

/**
 * Thrown at boot when a framework module registers one of the framework's
 * own jobs wrongly. It is the framework's own wiring, so an application
 * never causes it, and the message says so: someone who meets it should
 * report it rather than look for a mistake in their own code.
 */
export class FrameworkJobRegistrationError extends JobError
{
    public static override readonly displayName: string = "FrameworkJobRegistrationError";

    public override readonly code = "job-framework-registration" as const;

    /**
     * Ends every message: the registry is not exported, so only the
     * framework's own code registers framework jobs.
     */
    private static readonly REPORT_REQUEST: string =
        "This is a bug in Voltis itself, not in your application, so there is nothing to change in your code. " +
        "Please report it to the Voltis maintainers, with this message.";

    /** The name the job was to be registered under. */
    public readonly jobName: string;

    public readonly reason: FrameworkJobRegistrationReason;

    public constructor(jobName: string, reason: FrameworkJobRegistrationReason, options?: { cause?: unknown })
    {
        super(
            `The framework job '${jobName}' cannot be registered: ${FrameworkJobRegistrationError.describe(reason)} ` +
            FrameworkJobRegistrationError.REPORT_REQUEST,
            options
        );
        this.name = "FrameworkJobRegistrationError";
        this.jobName = jobName;
        this.reason = reason;
    }

    private static describe(reason: FrameworkJobRegistrationReason): string
    {
        switch (reason)
        {
            case "not-a-job":
                return "its class does not extend Job.";
            case "invalid-name":
                return "its name must be a plain class name, since a worker reads the job's name back off its key.";
            case "duplicate-name":
                return "another framework job is already registered under that name.";
            case "duplicate-class":
                return "its class is already registered.";
            case "no-transient-factory":
                return (
                    "its class has no transient framework factory on the container. Register one with " +
                    "registerFrameworkTransientFactory() first, so each attempt gets a fresh instance."
                );
            case "exception-handler-not-registered":
                return (
                    "the exception handler its class names has no framework factory on the container. Register " +
                    "one first, so the handler can be built in a built app as it is in development."
                );
        }
    }
}
