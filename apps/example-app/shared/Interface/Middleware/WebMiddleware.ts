import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

// TODO: Replace with the framework-provided WebMiddleware once HttpGroup.Web middleware
// (session, CSRF, etc.) lands in the Voltis framework and is exposed to userland.
export class WebMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        response.headers.set('X-Middleware', 'web');
        return response;
    }
}
