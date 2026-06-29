import type { ExceptionHandlerMapping, InputTransformReference, MiddlewareReference } from 'voltis/http';
import { ConvertEmptyStringsToNull, HttpKernelDefinition, TrimStrings } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';

/**
 * Userland HTTP kernel definition.
 *
 * Declarative configuration that the framework's HTTP runtime kernel reads
 * at boot:
 *   - `globalBeforeMiddleware` — middleware run before every request handler
 *   - `globalAfterMiddleware`  — middleware run after every request handler
 *   - `exceptionHandlers`      — mappings of exception classes to handlers
 *
 * The framework owns `register()`; userland only declares fields. When the
 * framework adds a new HTTP-channel concern in a future version, this
 * subclass picks it up automatically — only the abstract base changes.
 */
export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [
        // RequestLoggingMiddleware emits one log record per request on the HTTP
        // channel and threads a request id through async context. Remove if you
        // prefer a different request log format or none at all.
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
        // Add global after middleware here
    ];

    /**
     * Global userland exception handler mappings.
     *
     * Each entry maps one or more exception classes to a handler. When a
     * handler matches, `report()` always fires first (logging) and `render()`
     * runs independently (response shaping). Override either or both. The
     * framework default always runs as the safety floor for anything no
     * userland handler claims.
     *
     * Dispatch walks the thrown exception's prototype chain and runs the
     * closest registered ancestor — specific classes beat their base classes
     * automatically, and registration order does not matter. Each exception
     * class can be mapped to at most one handler; duplicates are rejected at
     * boot with a clear error.
     *
     * Example:
     *
     *   import { ValidationException } from 'voltis/validation';
     *   import { ValidationExceptionHandler } from '@shared/Interface/Exceptions/ValidationExceptionHandler';
     *
     *   protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
     *       {
     *           exceptions: [ValidationException],
     *           handler: ValidationExceptionHandler,
     *       },
     *   ];
     *
     * See packages/voltis-framework/docs/core-concepts/exception-handling.md
     * for the full guide, including the reporting-only handler pattern.
     */
    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        // Add global exception handler mappings here
    ];
}
