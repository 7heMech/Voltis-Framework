// Internal marker used by ControllerActionInvoker to signal that the
// controller's exception handler already wrote a log entry for this error.
// HttpKernel unwraps this before rendering so DefaultExceptionHandler.report()
// does not run a second time and produce a duplicate log entry.
export class AlreadyReportedError
{
    public constructor(public readonly original: unknown) {}
}
