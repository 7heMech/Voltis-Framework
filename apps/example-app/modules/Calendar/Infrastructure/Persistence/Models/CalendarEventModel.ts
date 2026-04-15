// Flat DB row shape for the calendar_events table.
// Maps 1:1 with the schema defined in Schema/calendar_events.ts — keep both in sync.
export class CalendarEventModel
{
    public constructor(
        public readonly id: string,
        public readonly title: string,
        public readonly date: Date,
        public readonly createdAt: Date,
        public readonly updatedAt: Date,
    ) {}
}
