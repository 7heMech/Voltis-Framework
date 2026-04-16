// Declarative schema definition for the calendar_events table.
// Used by the query builder for type-safe queries.
// TODO: integrate with voltis/database schema builder once available

export const calendarEventsSchema = {
    table: 'calendar_events',
    columns: {
        id: 'uuid',
        title: 'varchar(255)',
        date: 'timestamp',
        createdAt: 'timestamp',
        updatedAt: 'timestamp',
    },
} as const;
