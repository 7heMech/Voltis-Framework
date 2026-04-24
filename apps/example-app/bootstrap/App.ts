import { App } from 'voltis/system';
import { corsConfig } from '@config/cors';
import { globalBeforeMiddleware, globalAfterMiddleware } from '@bootstrap/Kernel';

export function createApplication(basePath: string)
{
    const app = new App({
        basePath: basePath,
    });

    app.cors(corsConfig);

    if (globalBeforeMiddleware.length > 0)
    {
        app.middleware(...globalBeforeMiddleware);
    }

    if (globalAfterMiddleware.length > 0)
    {
        app.afterMiddleware(...globalAfterMiddleware);
    }

    return app;
}
