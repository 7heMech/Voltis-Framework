import type { CommandContext } from "@voltis/modules/Console/CommandContext";
import { ExceptionHandler } from "@voltis/modules/ExceptionHandling/ExceptionHandler";

/**
 * Userland-facing abstract base for **console-channel** exception
 * handlers — the CLI sibling of `HttpExceptionHandler`.
 *
 * Declare a concrete subclass on the `exceptionHandlers` field of the
 * userland `ConsoleKernel` class in `bootstrap/ConsoleKernel.ts`. It
 * gets a chance to render an exception thrown from any command before
 * the framework's default console handler runs.
 *
 * Inherits the channel-agnostic `report()` contract (same
 * `ExceptionReport` value object, same single-log-entry rule as HTTP)
 * and adds the console render contract: return an **exit code** to
 * claim the outcome, or `null` to pass through to the next layer.
 *
 * Two modes, identical to the HTTP channel:
 *
 * 1. Render + report — override both; `render()` returns the exit
 *    code the invocation finishes with.
 * 2. Reporting-only — override only `report()`; the default `render()`
 *    returns `null` and the framework default decides the exit code.
 */
export abstract class ConsoleExceptionHandler extends ExceptionHandler<CommandContext>
{
    public static readonly displayName: string = "ConsoleExceptionHandler";

    /**
     * Override to claim the outcome with an exit code. The default
     * no-op returns null, making the handler reporting-only.
     */
    public async render(_error: unknown, _context: CommandContext): Promise<number | null>
    {
        return null;
    }
}
