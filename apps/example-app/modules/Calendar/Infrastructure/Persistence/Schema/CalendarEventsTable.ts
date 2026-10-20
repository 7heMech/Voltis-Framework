import { table, timestamp, timestamps, uuid, varchar } from 'voltis/database';

/**
 * The calendar_events table, as the query builder and
 * CalendarEventRepository type it — a declaration, not a migration:
 * `table()` emits no DDL, so the store route runs the bootstrap
 * statement below first, until migrations ship. The id is the event's
 * own UUIDv7, assigned when the event is created, and the timestamps()
 * pair is stamped by every commit under the table's timestamps option.
 */
export const calendarEvents = table('calendar_events', {
    id: uuid().primaryKey(),
    title: varchar(255),
    date: timestamp(3),
    ...timestamps(),
}, { timestamps: true });

/** Demo bootstrap only: the physical shape behind the declaration, as `create table if not exists`. */
export function calendarEventsCreateStatement(): string
{
    return 'create table if not exists calendar_events ('
        + 'id uuid primary key, title varchar(255) not null, date timestamp(3) not null, '
        + 'created_at timestamptz(3) not null default now(), updated_at timestamptz(3) not null default now())';
}
