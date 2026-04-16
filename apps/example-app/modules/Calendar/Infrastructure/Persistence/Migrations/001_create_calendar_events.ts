// TODO: extend Migration base class from voltis/database once available
// Migration is identified and ordered by its filename (001_create_calendar_events.ts)

export class CreateCalendarEventsTable
{
    public async up(): Promise<void>
    {
        // TODO: create table calendar_events
        //   id         uuid          primary key
        //   title      varchar(255)  not null
        //   date       timestamp     not null
        //   created_at timestamp     not null
        //   updated_at timestamp     not null
    }

    public async down(): Promise<void>
    {
        // TODO: drop table calendar_events
    }
}
