import { AppException } from "@voltis/modules/ExceptionHandling/AppException";

// The failure the fixture's jobs and listener throw when a case sets them
// to fail, which a suite can map to a handler on the job kernel.
export class ReportFailure extends AppException
{
    public static override readonly displayName: string = "ReportFailure";

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "ReportFailure";
    }
}
