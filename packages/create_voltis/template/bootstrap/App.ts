import { App } from 'voltis/system';
import { corsConfig, globalBeforeMiddleware, globalAfterMiddleware } from '@bootstrap/Kernel';

export function createApplication(basePath: string)
{
    const app = new App({
        basePath: basePath,
        hostname: "0.0.0.0",
        port: 3000,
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

    // Routes are registered by each module in its boot() hook.
    // Add your modules under modules/<ModuleName>/<ModuleName>Module.ts
    // and the framework will auto-discover and boot them at startup.

    return app;
}
