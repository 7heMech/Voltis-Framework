import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class CalendarThrottleMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // TODO: implement calendar-specific rate limiting
        const response = await next();
        response.headers.set('X-Calendar-Throttle', 'true');
        return response;
    }
}
