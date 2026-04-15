import { App } from 'voltis/system';
import { corsConfig, globalBeforeMiddleware, globalAfterMiddleware } from '@bootstrap/Kernel';
import { registerCalendarRoutes } from '@modules/Calendar/Interface/Routes/calendar.routes';
import { registerCalendarApiRoutes } from '@modules/Calendar/Interface/Routes/calendar-api.routes';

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
    // automatically by scanning modules/*/Interface/Routes/*.routes.ts files
    app.routes((router) =>
    {
        registerCalendarRoutes(router);
        registerCalendarApiRoutes(router);
    });

    return app;
}
