import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';

import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';
import { CalendarControllerExceptionHandler } from '@modules/Calendar/Interface/Controllers/Exceptions/CalendarControllerExceptionHandler';

export class CalendarControllerDefinition extends Controller
{
    protected static override exceptionHandler = CalendarControllerExceptionHandler;

    private readonly getEventsHandler: GetEventsHandler

    public constructor(getEventsHandler: GetEventsHandler)
    {
        super();
        this.getEventsHandler = getEventsHandler;
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const events = await this.getEventsHandler.handle({});
        return context.response.json({
            route: 'calendar.index',
            message: 'Calendar events listing',
            data: events,
        });
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        const id = context.request.params.id;

        // Demonstrates this.notFound() — the CalendarControllerExceptionHandler renders
        // a calendar-specific JSON shape for NotFoundException before it reaches the
        // framework's DefaultExceptionHandler.
        if (id === 'missing')
        {
            this.notFound(`Calendar event '${id}' does not exist.`);
        }

        return context.response.json({
            route: 'calendar.show',
            id,
        });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        // Demonstrates this.abort() with a dynamic status code. For unknown errors the
        // CalendarControllerExceptionHandler returns null, so the framework's
        // DefaultExceptionHandler renders a plain JSON 403.
        const body = await context.request.json<{ adminOnly?: boolean }>();

        if (body.adminOnly === true)
        {
            this.abort(HttpStatus.FORBIDDEN, 'Only admins may create calendar events.');
        }

        return context.response.json({
            route: 'calendar.store',
            message: 'Create calendar event — TODO: implement via CreateEventHandler',
        });
    }

    public async destroy(context: Context): Promise<HttpResponse>
    {
        // TODO: wire this up to a DeleteEventHandler once it exists. The idiomatic
        // DELETE response is 204 No Content — `empty()` defaults to 204, or use
        // `noContent()` as a semantic alias for the same result.
        void context.request.params.id;
        return context.response.empty();
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
