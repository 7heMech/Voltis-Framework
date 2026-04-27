import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

// TODO: Replace with the framework-provided AuthMiddleware once HttpGroup.Auth middleware
// lands in the Voltis framework and is exposed to userland.
export class AuthMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // TODO: implement application-level authentication check —
        // if the check fails, short-circuit with `return context.response.text("Unauthorized", 401);`
        const response = await next();
        response.headers.set('X-Middleware', 'auth');
        return response;
    }
}
