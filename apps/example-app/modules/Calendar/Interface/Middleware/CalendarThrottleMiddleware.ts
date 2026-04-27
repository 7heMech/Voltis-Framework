import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class CalendarThrottleMiddleware extends Middleware
{
    public async handle(
        context: Context,
        next: MiddlewareNext,
        limit: number = 60,
        window: string = '1m',
    ): Promise<HttpResponse>
    {
        // TODO: implement calendar-specific rate limiting using limit and window
        const response = await next();
        response.headers.set('X-Calendar-Throttle', `${limit}/${window}`);
        return response;
    }
}
