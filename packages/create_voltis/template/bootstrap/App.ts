import { App } from 'voltis/system';
import { corsConfig, globalBeforeMiddleware, globalAfterMiddleware } from '@bootstrap/Kernel';

export function createApplication(basePath: string)
{
    const app = new App({ basePath });

    app.cors(corsConfig);

    if (globalBeforeMiddleware.length > 0)
    {
        app.middleware(...globalBeforeMiddleware);
    }

    if (globalAfterMiddleware.length > 0)
    {
        app.afterMiddleware(...globalAfterMiddleware);
    }

    // TODO: once module auto-discovery is implemented, route registration will happen
    // automatically by scanning modules/*/Interface/Routes/*.routes.ts files.
    // Until then, import and register module route files here:
    app.routes((router) =>
    {
        // e.g. registerUserRoutes(router);
    });

    return app;
}
