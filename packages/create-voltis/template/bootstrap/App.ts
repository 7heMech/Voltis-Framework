import { App } from 'voltis/system';
import {
    exceptionHandlers,
    globalAfterMiddleware,
    globalBeforeMiddleware,
} from '@bootstrap/Kernel';

export function createApplication(basePath: string)
{
    const app = new App({
        basePath: basePath,
    });

    if (globalBeforeMiddleware.length > 0)
    {
        app.middleware(...globalBeforeMiddleware);
    }

    if (globalAfterMiddleware.length > 0)
    {
        app.afterMiddleware(...globalAfterMiddleware);
    }

    if (exceptionHandlers.length > 0)
    {
        app.exceptionHandlers(...exceptionHandlers);
    }

    // Routes are registered by each module in its boot() hook.
    // Add your modules under modules/<ModuleName>/<ModuleName>Module.ts
    // and the framework will auto-discover and boot them at startup.

    return app;
}
