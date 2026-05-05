import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { ExceptionReport } from "@voltis/modules/Http/ExceptionHandling/ExceptionReport";

export abstract class ControllerExceptionHandler
{
    // Called when render() returns null — i.e. this handler is not handling the
    // exception and it will pass through to DefaultExceptionHandler for rendering.
    // Must return an ExceptionReport so that logging cannot be accidentally skipped.
    // Use ExceptionReport.suppress() to explicitly opt out.
    public abstract report(error: unknown, context: Context): ExceptionReport;

    public abstract render(error: unknown, context: Context): Promise<HttpResponse | null>;
}
