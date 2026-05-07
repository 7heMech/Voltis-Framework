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
    public override register(_application: Application): void
    {
        // TODO: wire console-channel concerns once the Console runtime module is built.
    }
}
