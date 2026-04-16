import { Middleware } from 'voltis/http';
import type { Context, MiddlewareNext } from 'voltis/http';

export class CalendarAuthMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        // TODO: implement calendar-specific authentication/authorisation check
        await next();
    }
}
