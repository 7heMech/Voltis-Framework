import type { LocalDateTime } from 'voltis/datetime';

/** Create a calendar event: its title, and its date and time on the calendar. */
export class CreateEventAction
{
    public constructor(
        public readonly title: string,
        public readonly date: LocalDateTime,
    ) {}
}
