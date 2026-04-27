import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class CalendarAuthMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        response.headers.set('X-Calendar-Auth', 'true');
        return response;
    }
}
