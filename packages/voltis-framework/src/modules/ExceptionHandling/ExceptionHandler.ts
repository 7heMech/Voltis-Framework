import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";

/**
 * Channel-agnostic abstract base for userland exception handlers.
 *
 * Each concrete channel (HTTP, the console and jobs) provides its own
 * subclass that fixes the context type and adds a channel-specific
 * `render()` method whose return type matches that channel's response
 * shape:
 *
 *   - HTTP renders return `Promise<HttpResponse | null>`
 *   - Console renders return `Promise<number | null>`, an exit code
 *   - Job renders return `Promise<JobOutcome | null>`
 *
 * Userland code typically extends the channel's subclass — for example
 * `HttpExceptionHandler` from `voltis/http` — rather than this base
 * directly. Extend this base directly only when introducing a new channel
 * that the framework does not provide.
 *
 * `report()` is declared here because reporting is universal: every
 * channel uses the same `ExceptionReport` value object, the same
 * single-log-entry rule, and the same `ExceptionReport.suppress()` opt-out.
 * Only render varies between channels.
 *
 * **Render and report are independent.** Whenever a handler matches an
 * exception, the framework calls **both** `report()` and `render()`. They
 * have separate concerns:
 *
 *   - `report()` describes what (if anything) to log.
 *   - `render()` describes what response shape to produce (or `null` to
 *      let the next layer decide).
 *
 * Logging is never skipped because a handler "claimed" the response —
 * the original asymmetry of "render means no log" is gone. If you need a
 * matching handler to deliberately *not* log, return
 * `ExceptionReport.suppress()` from `report()`.
 */
export abstract class ExceptionHandler<ContextType>
{
    /**
     * Declare the log behaviour for this exception. Returning
     * `ExceptionReport.error/warn/info(...)` writes a log entry; returning
     * `ExceptionReport.suppress()` is an explicit, visible opt-out.
     *
     * **Optional.** The default implementation returns an
     * `ExceptionReport.error(...)` whose message is the thrown error's
     * and whose context holds the thrown value itself under `error`, so
     * the log writes its stack, its own fields and its cause chain, and
     * uncaught exceptions always leave a structured trail. Override to
     * customise the level, message, or contextual fields — or to return
     * `ExceptionReport.suppress()` when this exception type is genuinely
     * not worth logging (e.g. expected 4xx client errors).
     */
    public report(error: unknown, _context: ContextType): ExceptionReport
    {
        const message = ThrownValueDescriber.messageOf(error);
        // The thrown value itself, so the log writes all of it: its stack,
        // its own fields, its cause chain (`Logging/Formatters/LogValueNormaliser`).
        const reportContext: Record<string, unknown> = { error: error };

        return ExceptionReport.error(message, reportContext);
    }
}
