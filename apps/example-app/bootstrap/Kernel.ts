import type { MiddlewareReference } from 'voltis/http';

export const globalBeforeMiddleware: MiddlewareReference[] = [
    // TODO: register global before middleware here
    // e.g. RequestLogMiddleware
];

export const globalAfterMiddleware: MiddlewareReference[] = [
    // TODO: register global after middleware here
    // e.g. ResponseTimeMiddleware
];

// TODO: Middleware groups and aliases — deferred until framework supports them
// export const middlewareGroups = {
//     web: [] as MiddlewareReference[],
//     api: [] as MiddlewareReference[],
// };
