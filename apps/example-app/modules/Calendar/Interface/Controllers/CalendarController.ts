import { Context, Controller, bindController } from 'voltis/http';

import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';

class CalendarControllerDefinition extends Controller
{
    private readonly getEventsHandler: GetEventsHandler

    public constructor(getEventsHandler: GetEventsHandler)
    {
        super();
        this.getEventsHandler = getEventsHandler;
    }

    public async index(context: Context): Promise<void>
    {
        const events = await this.getEventsHandler.handle({});
        context.response.json({
            route: 'calendar.index',
            message: 'Calendar events listing',
            data: events,
        });
    }

    public async show(context: Context): Promise<void>
    {
        context.response.json({
            route: 'calendar.show',
            id: context.request.params.id,
        });
    }

    public async store(context: Context): Promise<void>
    {
        context.response.json({
            route: 'calendar.store',
            message: 'Create calendar event — TODO: implement via CreateEventHandler',
        });
    }

    public async destroy(context: Context): Promise<void>
    {
        context.response.json({
            route: 'calendar.destroy',
            id: context.request.params.id,
        });
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
