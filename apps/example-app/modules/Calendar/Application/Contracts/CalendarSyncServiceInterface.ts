/**
 * The calendar sync SyncCalendarJob runs. GoogleCalendarAdapter
 * implements it, and CalendarServiceProvider binds the two.
 */
export interface CalendarSyncServiceInterface
{
    /**
     * Syncs `provider`'s calendar and returns how many events it synced. It
     * stops once `signal` aborts, which the job's timeout and a worker's
     * drain do, and throws UnsupportedCalendarProviderException for a
     * provider it has no adapter for.
     */
    sync(provider: string, signal: AbortSignal): Promise<number>;
    // TODO: additional sync operations (push, pull, disconnect, etc.)
}
