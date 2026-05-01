import type { MiddlewareReference } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';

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
