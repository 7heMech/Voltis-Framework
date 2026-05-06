import type { ExceptionHandlerMapping, MiddlewareReference } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';

export const globalBeforeMiddleware: MiddlewareReference[] = [
    // RequestLoggingMiddleware emits one log record per request on the HTTP
    // channel and threads a request id through async context. Remove if you
    // prefer a different request log format or none at all.
    RequestLoggingMiddleware,
];

export const globalAfterMiddleware: MiddlewareReference[] = [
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
 *   import { ValidationException } from 'voltis/http';
 *   import { ValidationExceptionHandler } from '@shared/Interface/Exceptions/ValidationExceptionHandler';
 *
 *   export const exceptionHandlers: ExceptionHandlerMapping[] = [
 *       {
 *           exceptions: [ValidationException],
 *           handler: ValidationExceptionHandler,
 *       },
 *   ];
 *
 * See packages/voltis-framework/docs/core-concepts/exception-handling.md
 * for the full guide, including the reporting-only handler pattern.
 */
export const exceptionHandlers: ExceptionHandlerMapping[] = [
    // Add global exception handler mappings here
];
