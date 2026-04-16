import type { CorsConfig } from 'voltis/http';
import type { MiddlewareReference } from 'voltis/http';

export const corsConfig: CorsConfig = {
    origins: [],
    methods: '*',
    headers: '*',
};

export const globalBeforeMiddleware: MiddlewareReference[] = [
    // Add global before middleware here
];

export const globalAfterMiddleware: MiddlewareReference[] = [
    // Add global after middleware here
];

// TODO: Middleware groups and aliases — deferred until framework supports them
// export const middlewareGroups = {
//     web: [] as MiddlewareReference[],
//     api: [] as MiddlewareReference[],
// };
