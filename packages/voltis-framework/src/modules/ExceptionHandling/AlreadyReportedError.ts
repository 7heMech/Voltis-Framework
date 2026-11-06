/**
 * Channel-agnostic internal marker used by exception-handling layers to
 * signal that an upstream layer has already written a log entry for the
 * wrapped error. The current channel's outermost catch unwraps this so the
 * channel's default handler does not produce a duplicate log entry.
 *
 * Used by the layers that unwind through one another: HTTP
 * (`ControllerActionInvoker` → `HttpKernel`) and the console
 * (`ConsoleCommandInvoker` → `ConsoleKernel`). The job channel has no
 * such unwinding, since its kernel calls each layer in turn, so it passes
 * a flag between them instead.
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
