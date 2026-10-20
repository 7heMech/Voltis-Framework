/**
 * The calendar sync the SyncCalendarJob will run. GoogleCalendarAdapter
 * implements it, and CalendarServiceProvider binds the two.
 */
export interface CalendarSyncServiceInterface
{
    sync(): Promise<void>;
    // TODO: additional sync operations (push, pull, disconnect, etc.)
}
