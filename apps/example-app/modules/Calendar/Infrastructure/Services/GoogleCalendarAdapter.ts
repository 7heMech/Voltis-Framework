import type { CalendarSyncServiceInterface } from '@modules/Calendar/Application/Contracts/CalendarSyncServiceInterface';
import { CalendarProviderUnavailableException } from '@modules/Calendar/Application/Exceptions/CalendarProviderUnavailableException';
import { UnsupportedCalendarProviderException } from '@modules/Calendar/Application/Exceptions/UnsupportedCalendarProviderException';

// The Google Calendar side of the calendar sync. A demo for now: it calls no
// API, so it syncs no events, but it refuses a provider it does not serve and
// stops when its signal aborts, as the real adapter will.
export class GoogleCalendarAdapter implements CalendarSyncServiceInterface
{
    /**
     * A provider name the demo treats as one that is down, so every sync of
     * it fails: queue it to watch SyncCalendarJob retry, then run its
     * failed() hook once its attempts are used.
     */
    private static readonly UNAVAILABLE_DEMO_PROVIDER: string = 'unavailable';

    public async sync(provider: string, signal: AbortSignal): Promise<number>
    {
        if (provider === GoogleCalendarAdapter.UNAVAILABLE_DEMO_PROVIDER)
        {
            throw new CalendarProviderUnavailableException(provider);
        }

        if (provider !== 'google')
        {
            throw new UnsupportedCalendarProviderException(provider);
        }

        signal.throwIfAborted();

        // TODO: page through the Google Calendar API once credentials are
        // configured, checking `signal` between pages, and count the events.
        return 0;
    }
}
