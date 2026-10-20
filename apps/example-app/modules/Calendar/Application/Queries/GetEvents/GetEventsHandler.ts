import { Handler } from '@shared/Application/Handlers/Handler';
import type { GetEventsQuery } from './GetEventsQuery';
import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';
import type { CalendarEventReadModelInterface } from '@modules/Calendar/Infrastructure/Persistence/Contracts/CalendarEventReadModelInterface';

/** Answers a GetEventsQuery from the calendar's read model, within the query's date range. */
export class GetEventsHandler extends Handler
{
    public constructor(private readonly calendarEvents: CalendarEventReadModelInterface)
    {
        super();
    }

    public async handle(query: GetEventsQuery): Promise<CalendarEventDTO[]>
    {
        return this.calendarEvents.events(query.fromDate, query.toDate);
    }
}
