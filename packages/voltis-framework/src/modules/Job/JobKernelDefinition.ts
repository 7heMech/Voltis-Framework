import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import type { Application } from "@voltis/modules/System/Application";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";

/**
 * Userland-extension abstract base for the Job kernel definition.
 *
 * Userland subclasses this in `bootstrap/JobKernel.ts` and declares its
 * channel-specific configuration through the protected field below. Leaving
 * it at its default is a valid configuration.
 *
 * - `exceptionHandlers`: job-channel exception handler mappings, the exact
 *   analogue of the HTTP and console kernels' fields.
 *
 * The framework owns `register()`, so userland never has to know which
 * fluent method on `Application` a declared field corresponds to.
 *
 * Distinct from the framework's runtime `JobKernel`, which runs jobs: this
 * class is the declarative configuration surface that runtime reads at boot.
 */
export abstract class JobKernelDefinition extends KernelDefinition
{
    protected readonly exceptionHandlers: readonly JobExceptionHandlerMapping[] = [];

    /**
     * Framework-internal — **DO NOT override.** Wires every declared field
     * above into the application's fluent API. Subclasses customise the Job
     * channel by **declaring fields**, not by reimplementing `register()`.
     * Overriding it bypasses the framework's wiring and breaks new
     * Job-channel concerns added in future versions.
     */
    public override register(application: Application): void
    {
        if (this.exceptionHandlers.length > 0)
        {
            application.jobExceptionHandlers(...this.exceptionHandlers);
        }
    }
}
