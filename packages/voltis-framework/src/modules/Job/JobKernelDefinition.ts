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
    public override register(_application: Application): void
    {
        // TODO: wire job-channel concerns once the Job runtime module exists.
    }
}
