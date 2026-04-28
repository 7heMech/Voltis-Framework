import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';

export class CalendarControllerDefinition extends Controller
{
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
        return context.response.json({
            route: 'calendar.show',
            id: context.request.params.id,
        });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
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
