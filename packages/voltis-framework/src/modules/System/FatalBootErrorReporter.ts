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
 */
export class FatalBootErrorReporter
{
    public report(phase: string, error: unknown): void
    {
        const message = this.extractMessage(error);
        const stackTrace = this.extractStackTrace(error);

        console.error("");
        console.error("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.error(`  Voltis · Fatal error during ${phase}`);
        console.error("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.error("");
        console.error(`  ${message}`);
        console.error("");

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
        if (error instanceof Error && typeof error.stack === "string")
        {
            return error.stack;
        }

        return null;
    }
}
