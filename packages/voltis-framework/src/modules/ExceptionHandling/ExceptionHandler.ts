import type { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";

/**
 * Channel-agnostic abstract base for userland exception handlers.
 *
 * Each concrete channel (HTTP, jobs, queues, CLI commands) provides its
 * own subclass that fixes the context type and adds a channel-specific
 * `render()` method whose return type matches that channel's response
 * shape:
 *
 *   - HTTP renders return `Promise<HttpResponse | null>`
 *   - Job renders (future) might return `Promise<JobOutcome | null>`
 *   - Command renders (future) might return `Promise<ExitCode | null>`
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
 */
export abstract class ExceptionHandler<ContextType>
{
    /**
     * Declare the log behaviour for this exception. Returning
     * `ExceptionReport.error/warn/info(...)` writes a log entry; returning
     * `ExceptionReport.suppress()` is an explicit, visible opt-out.
     * Returning a value is required — the type signature exists so the
     * framework can guarantee a missing log entry never happens by accident.
     */
    public abstract report(error: unknown, context: ContextType): ExceptionReport;
}
