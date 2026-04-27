import type { MiddlewareReference } from 'voltis/http';

export const globalBeforeMiddleware: MiddlewareReference[] = [
    // TODO: register global before middleware here
    // e.g. RequestLogMiddleware
];

export const globalAfterMiddleware: MiddlewareReference[] = [
    // TODO: register global after middleware here
    // e.g. ResponseTimeMiddleware
];
