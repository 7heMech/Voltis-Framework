import type { Context, HttpResponse } from 'voltis/http';
import { ControllerExceptionHandler, NotFoundException } from 'voltis/http';

export class CalendarControllerExceptionHandler extends ControllerExceptionHandler
{
    public async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof NotFoundException)
        {
            return context.response.json({
                error: 'calendar_not_found',
                message: error.message,
            }, 404);
        }

        return null;
    }
}
