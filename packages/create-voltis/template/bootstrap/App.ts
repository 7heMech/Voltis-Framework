import { App } from 'voltis/system';
import { ConsoleKernel } from '@bootstrap/ConsoleKernel';
import { HttpKernel } from '@bootstrap/HttpKernel';
import { JobKernel } from '@bootstrap/JobKernel';

export function createApplication(basePath: string)
{
    // Routes are registered by each module in its boot() hook.
    // Add your modules under modules/<ModuleName>/<ModuleName>Module.ts
    // and the framework will auto-discover and boot them at startup.
    return new App({
        basePath: basePath,
        kernels: {
            http: new HttpKernel(),
            job: new JobKernel(),
            console: new ConsoleKernel(),
        },
    });
}
