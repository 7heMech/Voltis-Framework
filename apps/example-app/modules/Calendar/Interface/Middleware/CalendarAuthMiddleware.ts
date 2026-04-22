import { Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

export class CalendarAuthMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // TODO: implement calendar-specific authentication/authorisation check —
        // if the check fails, short-circuit with `return context.response.text("Unauthorized", 401);`
        return await next();
    }
}
