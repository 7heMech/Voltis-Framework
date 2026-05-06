import type { Context } from "@voltis/modules/Http/Context";

/**
 * Framework-internal abstract base for the unconditional **fallback**
 * exception handler that the kernel uses as its safety floor — the
 * baseline behaviour that runs whenever no userland handler claims the
 * exception. Implemented by `DefaultExceptionHandler`.
 *
 * Userland never extends or sees this class. Userland exception handlers
 * extend the userland-facing `HttpExceptionHandler` (or
 * `ControllerExceptionHandler`) instead — those have a narrower contract
 * focused on `render()` returning `HttpResponse | null` plus a
 * `report() → ExceptionReport` reporting hook. The fallback contract
 * here is wider (e.g. `renderNotFound`, `renderMethodNotAllowed`) because
 * the fallback also handles non-matched route outcomes that userland
 * handlers do not see.
 */
export abstract class FallbackExceptionHandler
{
    public abstract report(error: unknown, context: Context): void;
    public abstract render(error: unknown, context: Context): void;
    public abstract renderNotFound(context: Context): void;
    public abstract renderMethodNotAllowed(context: Context, allowHeader: string): void;
}
