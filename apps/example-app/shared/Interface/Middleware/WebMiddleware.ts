import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

// The app's own middleware for browser-facing routes. It runs in HttpGroup.Web
// after the framework's SessionMiddleware, so it can read context.session.
// TODO: CSRF protection is not enforced yet. The framework's CSRF middleware,
// which checks each form or request that changes state against the session's
// token, arrives with the auth work and joins HttpGroup.Web after SessionMiddleware.
export class WebMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        response.headers.set('X-Middleware', 'web');
        return response;
    }
}
