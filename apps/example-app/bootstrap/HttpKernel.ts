import type { ExceptionHandlerMapping, InputTransformReference, MiddlewareReference } from 'voltis/http';
import { ConvertEmptyStringsToNull, HttpKernelDefinition, TrimStrings } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';
import { ValidationException } from 'voltis/validation';
import { ValidationExceptionHandler } from '@shared/Interface/Exceptions/ValidationExceptionHandler';
import { NotFoundView } from '@shared/Interface/Views/Errors/NotFoundView';
import { ServerErrorView } from '@shared/Interface/Views/Errors/ServerErrorView';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [
        // RequestLoggingMiddleware emits one log record per request on the HTTP
        // channel, naming the request's id. Remove if you prefer a different
        // request log format or none at all.
        RequestLoggingMiddleware,
    ];

    /**
     * Application-wide input transforms, applied in order to the parsed body of
     * every request before the handler runs. Remove an entry (or the whole
     * field) to opt out. Order matters: TrimStrings runs first so a
     * whitespace-only field collapses to "" and is then converted to null.
     *
     * To add your own: implement the `InputTransform` contract and list the
     * class here. Put app-wide transforms in `shared/Interface/InputTransforms/`
     * and module-owned ones in `modules/<Module>/Interface/InputTransforms/` —
     * the inbound counterpart to `Interface/Middleware/`, distinct from
     * `Interface/Resources/` (which shapes outgoing responses).
     */
    protected override readonly inputTransforms: readonly InputTransformReference[] = [
        TrimStrings,
        ConvertEmptyStringsToNull,
    ];

    protected override readonly globalAfterMiddleware: readonly MiddlewareReference[] = [
        // TODO: register global after middleware here
        // e.g. ResponseTimeMiddleware
    ];

    /**
     * Global userland exception handler mappings.
     *
     * Each entry maps one or more exception classes to a handler. Dispatch walks
     * the thrown exception's prototype chain and runs the **closest registered
     * ancestor** — so specific classes always beat their base classes
     * automatically and registration order does not matter. Each exception class
     * can be mapped to at most one handler; duplicates are rejected at boot.
     *
     * The framework's `DefaultExceptionHandler` always runs as the safety floor
     * for anything no userland handler claims, so registration here is purely
     * additive.
     *
     * Both `report()` and `render()` always run independently when a handler
     * matches. `report()` fires first and declares the log entry; `render()`
     * runs next and shapes the response (or returns null to fall through to
     * the framework default). Two common patterns:
     *
     *   1. Render + report — override both methods. `report()` logs the event;
     *      `render()` returns a custom `HttpResponse` shape. The framework
     *      default's render is skipped. (e.g. `ValidationExceptionHandler` below)
     *
     *   2. Reporting-only — override only `report()`. The default `render()`
     *      returns null, so the framework default still shapes the response
     *      while the handler writes a domain-specific log entry. See
     *      `AuditExceptionHandler` in the same directory for an example —
     *      register it here when you need that behaviour.
     */
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        {
            exceptions: [ValidationException],
            handler: ValidationExceptionHandler,
        },
        // Example of registering a reporting-only handler — uncomment to enable.
        // Order is irrelevant: even if `AuditExceptionHandler` for [HttpException]
        // is listed before the validation entry above, the prototype-walk dispatch
        // still routes ValidationException to ValidationExceptionHandler (closer
        // ancestor wins). The audit handler would only catch HttpException
        // subclasses that are NOT registered to a more specific handler.
        //
        // {
        //     exceptions: [HttpException],
        //     handler: AuditExceptionHandler,
        // },
    ];

    /**
     * The app's own pages for the errors a browser is shown, by status.
     * A status with no view here, and a view that fails to render, get
     * the framework's built-in page; `default` would name one view for
     * every status with none of its own. A client that asks for JSON is
     * unaffected: it still gets the JSON error body.
     */
    protected override readonly errorViews = {
        404: NotFoundView,
        500: ServerErrorView,
    };
}
