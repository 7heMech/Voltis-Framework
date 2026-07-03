import type { ConsoleExceptionHandlerMapping } from "@voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import type { CommandClass } from "@voltis/modules/Console/Types/CommandClass";
import type { Application } from "@voltis/modules/System/Application";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";

/**
 * Userland-extension abstract base for the Console kernel definition.
 *
 * Userland subclasses this in `bootstrap/ConsoleKernel.ts` and declares
 * its channel-specific configuration via the protected fields below.
 * Every field is optional — leaving them at their defaults is a valid
 * configuration in which commands are simply auto-discovered.
 *
 * - `commands` — explicit command class references for classes OUTSIDE
 *   the conventional scan roots (e.g. shipped by a third-party
 *   package). Commands inside `modules/<M>/Interface/Commands/` or
 *   `shared/Interface/Commands/` are auto-discovered and never need
 *   listing here.
 * - `discoverCommands` — set `false` to disable the auto-discovery
 *   scan entirely; only framework and explicitly-listed commands run.
 * - `exceptionHandlers` — console-channel exception handler mappings,
 *   the exact analogue of the HTTP kernel's field.
 * - `aliases` — shorthand → full command name (e.g.
 *   `{ migrate: "db:migrate" }`).
 *
 * The framework owns `register()` so userland never has to know which
 * fluent methods on `Application` correspond to which declared field.
 * Subclasses customise the channel by **declaring fields**, not by
 * reimplementing `register()`.
 *
 * Distinct from the framework's runtime `ConsoleKernel` (which parses
 * argv and dispatches commands): that class is the authoritative
 * console runtime; this class is the declarative configuration surface
 * that runtime reads at boot.
 */
export abstract class ConsoleKernelDefinition extends KernelDefinition
{
    protected readonly commands: readonly CommandClass[] = [];
    protected readonly discoverCommands: boolean = true;
    protected readonly exceptionHandlers: readonly ConsoleExceptionHandlerMapping[] = [];
    protected readonly aliases: Readonly<Record<string, string>> = {};

    /**
     * Framework-internal — **DO NOT override.** Wires every declared
     * field above into the application's fluent API. Subclasses
     * customise the Console channel by declaring fields, not by
     * reimplementing `register()`. Overriding it bypasses the
     * framework's wiring and breaks new Console-channel concerns added
     * in future versions.
     */
    public override register(application: Application): void
    {
        if (this.commands.length > 0)
        {
            application.consoleCommands(...this.commands);
        }

        if (this.discoverCommands === false)
        {
            application.disableConsoleCommandDiscovery();
        }

        if (this.exceptionHandlers.length > 0)
        {
            application.consoleExceptionHandlers(...this.exceptionHandlers);
        }

        if (Object.keys(this.aliases).length > 0)
        {
            application.consoleCommandAliases(this.aliases);
        }
    }
}
