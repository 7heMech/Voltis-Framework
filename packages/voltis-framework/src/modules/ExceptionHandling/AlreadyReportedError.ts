/**
 * Channel-agnostic internal marker used by exception-handling layers to
 * signal that an upstream layer has already written a log entry for the
 * wrapped error. The current channel's outermost catch unwraps this so the
 * channel's default handler does not produce a duplicate log entry.
 *
 * Today this is used by the HTTP layer (`ControllerActionInvoker` →
 * `HttpKernel`); future channels that introduce multiple exception
 * handler layers (jobs, queues, CLI commands) reuse the same marker.
 */
export class AlreadyReportedError
{
    public constructor(public readonly original: unknown) {}
}
