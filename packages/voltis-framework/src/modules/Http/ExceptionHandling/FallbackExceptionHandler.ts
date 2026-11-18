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
    /**
     * Writes the answer to `error` on the context's response. Asynchronous
     * because an answer may read the request's body first, as the redirect
     * back after a failed validation does.
     */
    public abstract render(error: unknown, context: Context): Promise<void>;
    public abstract renderNotFound(context: Context): void;
    public abstract renderMethodNotAllowed(context: Context, allowHeader: string): void;

    /**
     * Render the framework's last-resort 500 in the format the client prefers —
     * a **negotiated** body (HTML page for a browser, JSON envelope for an API
     * client) with `Vary: Accept`, exactly like every other error the kernel
     * renders. Used by the kernel's crash-fallback paths: a userland handler
     * that threw inside `report()` / `render()`, and a cookie-flush failure at
     * finalisation.
     *
     * **Contract: this method must never throw.** It is itself a fallback, so an
     * implementation renders a minimal JSON 500 as an internal safety floor if
     * even the negotiated render fails — guaranteeing a response always reaches
     * the client rather than escaping as an unhandled rejection.
     */
    public abstract renderServerError(context: Context): void;
}
