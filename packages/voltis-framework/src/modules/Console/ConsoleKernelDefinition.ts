import type { Application } from "@voltis/modules/System/Application";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";

/**
 * Placeholder abstract base for the Console kernel definition.
 *
 * Userland subclasses this in `bootstrap/ConsoleKernel.ts` so the bootstrap
 * structure is in place ahead of the Console channel runtime. Until the
 * Console runtime module is fully built, the placeholder has no fields and
 * `register()` is a no-op.
 *
 * Future additions will mirror `HttpKernelDefinition`: a
 * `ConsoleExceptionHandler` mapping list and any per-channel concerns the
 * Console runtime needs (CLI command registration, signature definitions,
 * and so on).
 */
export abstract class ConsoleKernelDefinition extends KernelDefinition
{
    /**
     * Framework-internal — **DO NOT override.** Once the Console runtime
     * module is built, this method will wire declared fields (console-specific
     * exception handlers, CLI command registrations, and so on) into the
     * application. Subclasses customise the Console channel by **declaring
     * fields**, not by reimplementing `register()`. Overriding it bypasses
     * the framework's wiring and breaks new Console-channel concerns added in
     * future versions.
     */
    public override register(_application: Application): void
    {
        // TODO: wire console-channel concerns once the Console runtime module is built.
    }
}
