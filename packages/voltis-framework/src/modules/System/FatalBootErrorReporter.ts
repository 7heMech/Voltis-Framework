import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { SourcePositionFrame } from "#voltis/modules/System/SourcePositionFrame";

/**
 * Reports fatal errors that occur during application boot or run with a clear,
 * developer-friendly banner, then terminates the process.
 *
 * Voltis treats boot/startup errors as unrecoverable — if the framework cannot
 * successfully initialise or launch, the process must exit rather than leaving
 * it in a partially-initialised state. This class centralises how those failures
 * are surfaced so the output is consistent and actionable.
 *
 * ## Why this stays on `console.error`
 *
 * Every other framework startup path now goes through the {@link Logger}, but
 * fatal-boot reporting deliberately does **not**. The Logger and its transports
 * may themselves be the cause of the boot failure (e.g. invalid `logging`
 * config, unwritable log directory) — routing the diagnostic through the same
 * machinery that just failed would silently swallow the error or trigger a
 * cascading crash. `console.error` is the most reliable channel available and
 * is guaranteed to work even when the Logger has not yet been bootstrapped.
 *
 * ## Why the message and stack are sanitised
 *
 * A boot error's message often quotes a configured value back — the
 * time zone an `InvalidZoneError` names, a path, an env value — and a
 * configured value comes from outside the process. Both the message and
 * the stack trace pass through `ControlCharacterSanitiser.sanitiseMultiline`
 * before they reach the terminal, so a control character in such a value
 * cannot recolour the output, move the cursor or retitle the window.
 * Newlines and tabs survive, so a multi-line message keeps its layout.
 *
 * ## Where a file could not be loaded
 *
 * A file of the application that Bun cannot parse or compile, such as a
 * view with a syntax error, fails the boot with an error that names no
 * file in its message ("Unexpected ;") and has no stack trace. Bun puts
 * the place in its `position`, so the banner shows it below the
 * message: the file, line and column, and the line of code with a
 * marker under the column ({@link SourcePositionFrame}).
 */
export class FatalBootErrorReporter
{
    /**
     * The errors this reporter has rendered, so exit paths can treat
     * "the banner already printed" as a mechanical fact instead of an
     * assumption. A WeakSet: entries die with their errors, and only
     * object errors can be tracked — a thrown primitive is never
     * marked, so a catch-side fallback prints it (the safe direction:
     * a primitive the reporter DID render prints twice rather than a
     * failure exiting with empty stderr).
     */
    private readonly reportedErrors = new WeakSet<object>();

    public report(phase: string, error: unknown): void
    {
        if (typeof error === "object" && error !== null)
        {
            this.reportedErrors.add(error);
        }

        const message = ControlCharacterSanitiser.sanitiseMultiline(this.extractMessage(error));
        const sourceFrameLines = SourcePositionFrame.linesFor(error);
        const rawStackTrace = this.extractStackTrace(error);
        const stackTrace = rawStackTrace === null ? null : ControlCharacterSanitiser.sanitiseMultiline(rawStackTrace);

        console.error("");
        console.error("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.error(`  Voltis · Fatal error during ${phase}`);
        console.error("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.error("");
        console.error(`  ${message}`);
        console.error("");

        if (sourceFrameLines !== null)
        {
            for (const sourceFrameLine of sourceFrameLines)
            {
                console.error(sourceFrameLine === "" ? "" : `  ${sourceFrameLine}`);
            }

            console.error("");
        }

        if (stackTrace !== null)
        {
            console.error("  Stack trace:");
            console.error("");
            console.error(stackTrace);
            console.error("");
        }

        console.error("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.error("");
    }

    /** Whether {@link report} has rendered the banner for this exact error. */
    public hasReported(error: unknown): boolean
    {
        return typeof error === "object" && error !== null && this.reportedErrors.has(error);
    }

    private extractMessage(error: unknown): string
    {
        if (error instanceof Error)
        {
            return error.message;
        }

        if (typeof error === "string")
        {
            return error;
        }

        return "An unknown error occurred.";
    }

    private extractStackTrace(error: unknown): string | null
    {
        return ThrownValueDescriber.stackOf(error) ?? null;
    }
}
