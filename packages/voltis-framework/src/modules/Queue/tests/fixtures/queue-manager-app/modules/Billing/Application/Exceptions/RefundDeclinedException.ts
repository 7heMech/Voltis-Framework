import { AppException } from "@voltis/modules/ExceptionHandling/AppException";

// What the fixture's refund job throws: a failure an application maps to
// a handler in its job kernel.
export class RefundDeclinedException extends AppException
{
    public static override readonly displayName: string = "RefundDeclinedException";

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "RefundDeclinedException";
    }
}
