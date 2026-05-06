/**
 * Channel-agnostic internal marker used by exception-handling layers to
 * signal that an upstream layer has already written a log entry for the
 * wrapped error. The current channel's outermost catch unwraps this so the
 * channel's default handler does not produce a duplicate log entry.
 *
 * Today this is used by the HTTP layer (`ControllerActionInvoker` →
 * `HttpKernel`); future channels that introduce multiple exception
 * handler layers (jobs, queues, CLI commands) reuse the same marker.
 *
 * **Intentionally not an `Error` subclass.** This is a control-flow marker,
 * not a real error: no stack trace is needed (the wrapped `original`
 * already has one) and `instanceof Error` returns `false` so generic
 * `catch (e) { if (e instanceof Error) log(e); }` middleware never
 * accidentally swallows it as a real error. The only code that should
 * ever see this type is the kernel's catch block, which explicitly checks
 * for it via `instanceof AlreadyReportedError` and unwraps `.original`.
 */
export class AlreadyReportedError
{
    public constructor(public readonly original: unknown) {}
}
