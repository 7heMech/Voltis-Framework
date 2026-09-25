import { table, timestamp, uuid, varchar } from 'voltis/database';

/**
 * The calendar_events table as the query builder types it — a
 * declaration, not a migration: `table()` emits no DDL. The Calendar
 * module's persistence is in-memory today; this is the shape a
 * database-backed repository would query against.
 */
export const calendarEvents = table('calendar_events', {
    id: uuid().primaryKey(),
    title: varchar(255),
    date: timestamp(3),
    createdAt: timestamp(3, 'created_at'),
    updatedAt: timestamp(3, 'updated_at'),
});
