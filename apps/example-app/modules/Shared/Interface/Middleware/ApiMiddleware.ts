import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

// TODO: Replace with the framework-provided ApiMiddleware once HttpGroup.Api middleware
// (throttling, JSON response formatting, etc.) lands in the Voltis framework and is exposed to userland.
export class ApiMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        response.headers.set('X-Middleware', 'api');
        return response;
    }
}
