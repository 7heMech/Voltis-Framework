import type { ExceptionHandlerMapping, MiddlewareReference } from 'voltis/http';
import { ValidationException } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';
import { ValidationExceptionHandler } from '@shared/Interface/Exceptions/ValidationExceptionHandler';

export const globalBeforeMiddleware: MiddlewareReference[] = [
    // RequestLoggingMiddleware emits one log record per request on the HTTP
    // channel and threads a request id through async context. Remove if you
    // prefer a different request log format or none at all.
    RequestLoggingMiddleware,
];

export const globalAfterMiddleware: MiddlewareReference[] = [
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
 * Two patterns are supported:
 *
 *   1. Render + report — the handler overrides both methods. `render()`
 *      returns an `HttpResponse` (e.g. `ValidationExceptionHandler` below).
 *
 *   2. Reporting-only — the handler overrides only `report()`. The default
 *      `render()` returns null, so the framework default still shapes the
 *      response while the handler writes a domain-specific log entry. See
 *      `AuditExceptionHandler` in the same directory for an example —
 *      register it here when you need that behaviour.
 */
export const exceptionHandlers: ExceptionHandlerMapping[] = [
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
