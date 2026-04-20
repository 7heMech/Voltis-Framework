import { App } from 'voltis/system';
import { corsConfig, globalBeforeMiddleware, globalAfterMiddleware } from '@bootstrap/Kernel';

export function createApplication(basePath: string)
{
    // TODO: Move config to a config file later, like config/app.ts.
    const app = new App({
        basePath: basePath,
        hostname: "0.0.0.0",
        port: 80,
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

    // TODO: Check if routes are all handled by the modules.
    // Routes are registered by each module in its boot() hook; auto-discovery of modules
    // happens at boot via the framework's ModuleDiscoverer.

    return app;
}
