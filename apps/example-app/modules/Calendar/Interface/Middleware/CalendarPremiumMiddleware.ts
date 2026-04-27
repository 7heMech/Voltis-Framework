import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class CalendarPremiumMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // TODO: implement calendar premium feature access check
        const response = await next();
        response.headers.set('X-Calendar-Premium', 'true');
        return response;
    }
}
