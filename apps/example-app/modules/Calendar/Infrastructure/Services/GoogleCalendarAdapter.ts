import type { CalendarSyncServiceInterface } from '@modules/Calendar/Application/Contracts/CalendarSyncServiceInterface';

export class GoogleCalendarAdapter implements CalendarSyncServiceInterface
{
    // TODO: constructor(private readonly credentials: GoogleCalendarCredentials) {}

    public async sync(): Promise<void>
    {
        // TODO: implement Google Calendar sync via Google Calendar API
        throw new Error('Not yet implemented.');
    }
}
