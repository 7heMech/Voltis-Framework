import { config } from 'voltis/config';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import type { WelcomeJson } from '@modules/Welcome/Interface/Resources/WelcomeJson';

/**
 * The starter controller. Each action takes the request's context and
 * returns a response; bindController() hands the routes file the
 * actions as route references, and the container builds the
 * controller, with any constructor dependencies, to run one.
 */
export class WelcomeControllerDefinition extends Controller
{
    public static readonly displayName: string = 'WelcomeController';

    /** What the welcome page shows, which it reads through the browser's client. */
    public async show(context: Context): Promise<HttpResponse>
    {
        const welcome: WelcomeJson = {
            applicationName: config.getOrFail<string>('app.name'),
            environment: config.getOrFail<string>('app.environment'),
        };

        return context.response.json(welcome);
    }
}

export const WelcomeController = bindController(WelcomeControllerDefinition);
