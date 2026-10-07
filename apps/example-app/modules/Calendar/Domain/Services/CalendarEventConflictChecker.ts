import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';
import type { EventDate } from '@modules/Calendar/Domain/ValueObjects/EventDate';

// Pure domain service.
// Lives in Domain/Services/ because this rule does not naturally belong on a single
// entity or value object. Domain services must not depend on Infrastructure.
export class CalendarEventConflictChecker
{
    public hasConflict(existingEvents: CalendarEvent[], proposedDate: EventDate): boolean
    {
        // TODO: implement overlap/conflict detection by comparing each event's
        // getDate() with proposedDate (both wrap a LocalDateTime).
        // This is an example of pure domain logic that belongs in Domain/Services/.
        throw new Error('Not yet implemented.');
    }
}
