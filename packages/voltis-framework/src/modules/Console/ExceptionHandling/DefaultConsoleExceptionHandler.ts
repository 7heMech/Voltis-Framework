import type { CommandContext } from "#voltis/modules/Console/CommandContext";
import { CommandFailedError } from "#voltis/modules/Console/Errors/CommandFailedError";
import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";
import { NonInteractivePromptError } from "#voltis/modules/Console/Errors/NonInteractivePromptError";
import { PromptCancelledError } from "#voltis/modules/Console/Errors/PromptCancelledError";
import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";

/**
 * The framework's console safety floor — always runs last, always
 * produces an exit code, so no exception ever escapes an invocation
 * unrendered. Userland handlers are purely additive on top.
 *
 * Outcome mapping:
 *
 * - `ValidationException` → styled per-field errors, exit 2
 *   (`INVALID` — a known command given bad input).
 * - `CommandFailedError` (a deliberate `this.fail(...)`) → its
 *   message, its chosen exit code, no stack trace.
 * - `PromptCancelledError` (Ctrl+C mid-prompt) → a muted `Cancelled.`
 *   line, exit 130 — a user decision, not an error.
 * - Any other `ConsoleError` → its curated message alone (class name
 *   and stack trace at `-v` and above), exit 1.
 * - Anything else → error line (stack trace at `-v` and above), exit 1.
 *
 * The expected outcomes (fail, cancel, invalid input, and a prompt
 * refused in a non-interactive run) suppress log reporting — they are
 * results, not application failures, exactly as HTTP's default handler
 * treats expected 4xx outcomes. Every other `ConsoleError` keeps its
 * error-level entry DELIBERATELY: what remains reachable on the
 * logging (application) tier — invalid exit codes, authoring and
 * invariant failures — is a programmer error, and a loud log is the
 * point. Genuine crashes report at error level with the thrown value
 * itself in the entry's context, so the log writes its stack, its own
 * fields and its cause chain.
 *
 * Every error-derived string renders through
 * `ControlCharacterSanitiser.sanitiseMultiline`: exception text that
 * embeds untrusted input cannot inject terminal escape sequences,
 * while genuine newlines and tab alignment survive untouched.
 */
export class DefaultConsoleExceptionHandler
{
    public static readonly displayName: string = "DefaultConsoleExceptionHandler";

    public report(error: unknown, _context: CommandContext): ExceptionReport
    {
        if (
            error instanceof ValidationException
            || error instanceof CommandFailedError
            || error instanceof PromptCancelledError
            || error instanceof NonInteractivePromptError
        )
        {
            return ExceptionReport.suppress();
        }

        const message = ThrownValueDescriber.messageOf(error);
        // The thrown value itself, so the log writes all of it: its stack,
        // its own fields, its cause chain (`Logging/Formatters/LogValueNormaliser`).
        const reportContext: Record<string, unknown> = { error: error };

        return ExceptionReport.error(message, reportContext);
    }

    public render(error: unknown, context: CommandContext): number
    {
        if (error instanceof ValidationException)
        {
            return this.renderValidationException(error, context);
        }

        if (error instanceof PromptCancelledError)
        {
            context.io.comment("Cancelled.");

            return error.exitCode;
        }

        if (error instanceof CommandFailedError)
        {
            context.io.error(ControlCharacterSanitiser.sanitiseMultiline(error.message));

            return error.exitCode;
        }

        if (error instanceof ConsoleError)
        {
            return this.renderConsoleError(error, context);
        }

        return this.renderUnexpectedError(error, context);
    }

    private renderValidationException(error: ValidationException, context: CommandContext): number
    {
        context.io.error("Invalid input:");

        for (const [fieldPath, messages] of Object.entries(error.errors))
        {
            for (const message of messages)
            {
                context.io.error(ControlCharacterSanitiser.sanitiseMultiline(`  ${fieldPath}: ${message}`));
            }
        }

        return ExitCode.Invalid;
    }

    /**
     * Framework console errors carry curated, self-sufficient guidance
     * text — the class name is internal noise to the person at the
     * terminal, so only the message renders by default. At `-v` the
     * stack (whose first line names the class) is added for debugging.
     */
    private renderConsoleError(error: ConsoleError, context: CommandContext): number
    {
        context.io.error(ControlCharacterSanitiser.sanitiseMultiline(error.message));

        if (context.io.isVerbose() && error.stack !== undefined)
        {
            context.io.error(ControlCharacterSanitiser.sanitiseMultiline(error.stack));
        }

        return ExitCode.Failure;
    }

    private renderUnexpectedError(error: unknown, context: CommandContext): number
    {
        if (error instanceof Error)
        {
            context.io.error(ControlCharacterSanitiser.sanitiseMultiline(`${error.name}: ${error.message}`));

            if (context.io.isVerbose() && error.stack !== undefined)
            {
                context.io.error(ControlCharacterSanitiser.sanitiseMultiline(error.stack));
            }
        }
        else
        {
            context.io.error(ControlCharacterSanitiser.sanitiseMultiline(ThrownValueDescriber.textOf(error)));
        }

        return ExitCode.Failure;
    }
}
