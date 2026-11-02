import type { Application } from "@voltis/modules/System/Application";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";

/**
 * Placeholder abstract base for the Job kernel definition.
 *
 * Userland subclasses this in `bootstrap/JobKernel.ts` so the bootstrap
 * structure is in place ahead of the Job channel runtime. Until the Job
 * runtime module lands, the placeholder has no fields and `register()` is a
 * no-op.
 *
 * Future additions will mirror `HttpKernelDefinition`: a `JobExceptionHandler`
 * mapping list and any per-channel middleware-equivalent concept the Job
 * runtime needs (retry policy, queue configuration, and so on).
 */
export abstract class JobKernelDefinition extends KernelDefinition
{
    /**
     * Framework-internal — **DO NOT override.** Once the Job runtime module
     * lands, this method will wire declared fields (job-specific exception
     * handlers, queue/retry configuration, and so on) into the application.
     * Subclasses customise the Job channel by **declaring fields**, not by
     * reimplementing `register()`. Overriding it bypasses the framework's
     * wiring and breaks new Job-channel concerns added in future versions.
     */
    public override register(_application: Application): void
    {
        // TODO: wire job-channel concerns once the Job runtime module exists.
        // Each job runs in a scope of its own from `container.runInScope()`,
        // which ends it with the job's outcome; the runtime adds queues,
        // retries and failure records around it.
    }
}
