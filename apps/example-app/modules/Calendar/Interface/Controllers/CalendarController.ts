import type { Context } from 'voltis/http';

// TODO: extend Controller base class from voltis/http once it exists
// TODO: wrap export with bindController() once the framework utility is built:
//   export const CalendarController = bindController(CalendarControllerDefinition);
export class CalendarController
{
    // TODO: constructor(private readonly getEventsHandler: GetEventsHandler, private readonly createEventHandler: CreateEventHandler) {}

    public async index(context: Context): Promise<void>
    {
        // TODO: dispatch GetEventsQuery via handler, return CalendarEventResource collection
        context.response.json({ message: 'Calendar events — TODO: implement via GetEventsHandler' });
    }

    public async show(context: Context): Promise<void>
    {
        // TODO: dispatch GetEventQuery via handler, return CalendarEventResource
        context.response.json({ message: 'Calendar event — TODO: implement via GetEventHandler' });
    }

    public async store(context: Context): Promise<void>
    {
        // TODO: validate via CreateEventRequest, dispatch CreateEventCommand
        context.response.json({ message: 'Create calendar event — TODO: implement via CreateEventHandler' });
    }

    public async destroy(context: Context): Promise<void>
    {
        // TODO: dispatch DeleteEventCommand via handler
        context.response.json({ message: 'Delete calendar event — TODO: implement via DeleteEventHandler' });
    }
}
