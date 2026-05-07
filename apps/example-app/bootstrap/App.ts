import { App } from 'voltis/system';
import { ConsoleKernel } from '@bootstrap/ConsoleKernel';
import { HttpKernel } from '@bootstrap/HttpKernel';
import { JobKernel } from '@bootstrap/JobKernel';

export function createApplication(basePath: string)
{
    return new App({
        basePath: basePath,
        kernels: {
            http: new HttpKernel(),
            job: new JobKernel(),
            console: new ConsoleKernel(),
        },
    });
}
