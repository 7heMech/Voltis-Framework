export interface CalendarSyncServiceInterface
{
    sync(): Promise<void>;
    // TODO: additional sync operations (push, pull, disconnect, etc.)
}
