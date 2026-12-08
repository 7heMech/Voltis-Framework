import { table, timestamp, timestamps, uuid, varchar } from 'voltis/database';

/**
 * The calendar_events table, as the query builder and
 * CalendarEventRepository type it. `table()` emits no DDL: the table is
 * created by database/migrations/0001_create_calendar_events.sql, which
 * `bun voltis db:migrate` runs, and a change to it is a new migration
 * beside that one, written in the same commit as the change here.
 * The id is the event's own UUIDv7, assigned when the event is created,
 * and the timestamps() pair is stamped by every commit under the table's
 * timestamps option.
 */
export const calendarEvents = table('calendar_events', {
    id: uuid().primaryKey(),
    title: varchar(255),
    date: timestamp(3),
    ...timestamps(),
}, { timestamps: true });
