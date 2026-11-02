import type { Context, HttpResponse } from 'voltis/http';
import { ControllerExceptionHandler, ExceptionReport, NotFoundException } from 'voltis/http';

export class CalendarControllerExceptionHandler extends ControllerExceptionHandler
{
    public static readonly displayName: string = 'CalendarControllerExceptionHandler';

    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.error(
            error instanceof Error ? error.message : "An unexpected error occurred in the calendar module.",
            {
                error: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
            }
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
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
