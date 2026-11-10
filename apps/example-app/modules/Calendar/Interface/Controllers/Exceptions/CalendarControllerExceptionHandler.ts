import type { Context, HttpResponse } from 'voltis/http';
import { ControllerExceptionHandler, ExceptionReport, HttpStatus, NotFoundException } from 'voltis/http';

import { CalendarProviderUnavailableException } from '@modules/Calendar/Application/Exceptions/CalendarProviderUnavailableException';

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

        // Under the sync driver a job runs inside the request that queues it,
        // so a sync that fails on its last attempt comes back here.
        if (error instanceof CalendarProviderUnavailableException)
        {
            return context.response.json({
                error: 'calendar_provider_unavailable',
                message: error.message,
            }, HttpStatus.SERVICE_UNAVAILABLE);
        }

        return null;
    }
}
