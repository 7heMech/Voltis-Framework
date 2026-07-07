import type { CommandClass, ConsoleExceptionHandlerMapping } from 'voltis/console';
import { ConsoleKernelDefinition } from 'voltis/console';

/**
 * Userland console kernel definition.
 *
 * Commands are auto-discovered from `modules/<Module>/Interface/Commands/`
 * and `shared/Interface/Commands/` — nothing needs registering here for the
 * common case. The declared fields below customise the console channel;
 * every field is optional and the framework wires them automatically.
 */
export class ConsoleKernel extends ConsoleKernelDefinition
{
    // Explicit command classes OUTSIDE the scanned paths (e.g. shipped by a
    // package). Auto-discovered commands never need listing here.
    protected override readonly commands: readonly CommandClass[] = [
        // ThirdPartyPackageCommand,
    ];

    // Console-channel exception handlers — the CLI analogue of HttpKernel's
    // exceptionHandlers field, with identical prototype-chain dispatch.
    protected override readonly exceptionHandlers: readonly ConsoleExceptionHandlerMapping[] = [
        // {
        //     exceptions: [DomainException],
        //     handler: AuditConsoleExceptionHandler,
        // },
    ];

    // Shorthand aliases, expanded before command resolution.
    protected override readonly aliases: Readonly<Record<string, string>> = {
        // sync: 'calendar:sync',
    };
}
