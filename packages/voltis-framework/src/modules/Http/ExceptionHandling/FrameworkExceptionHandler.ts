import type { Context } from "@voltis/modules/Http/Context";

/**
 * Framework-internal abstract base for the always-on exception handler that
 * the kernel uses as the safety floor. Implemented by `DefaultExceptionHandler`.
 *
 * This class is intentionally not exported from `voltis/http` — userland
 * exception handlers extend the userland-facing `ExceptionHandler` class
 * instead, which has a narrower contract focused on render/report only.
 */
export abstract class FrameworkExceptionHandler
{
    public abstract report(error: unknown, context: Context): void;
    public abstract render(error: unknown, context: Context): void;
    public abstract renderNotFound(context: Context): void;
    public abstract renderMethodNotAllowed(context: Context, allowHeader: string): void;
}
