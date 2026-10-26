import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

/**
 * The starter controller. Each action takes the request's context and
 * returns a response; bindController() hands the routes file the
 * actions as route references, and the container builds the
 * controller, with any constructor dependencies, to run one.
 */
export class WelcomeControllerDefinition extends Controller
{
    public static readonly displayName: string = 'WelcomeController';

    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ message: 'Welcome to Voltis.' });
    }
}

export const WelcomeController = bindController(WelcomeControllerDefinition);
