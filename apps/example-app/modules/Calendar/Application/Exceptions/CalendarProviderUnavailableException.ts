import { AppException } from 'voltis/exceptions';

// A calendar provider that could not be reached. Unlike an unsupported
// provider, it may be back soon, so SyncCalendarJob is retried for it as the
// job declares, and its failed() hook runs once the attempts are used.
export class CalendarProviderUnavailableException extends AppException
{
    public static override readonly displayName: string = 'CalendarProviderUnavailableException';

    public readonly provider: string;

    public constructor(provider: string)
    {
        super(`The calendar provider '${provider}' could not be reached.`);
        this.name = 'CalendarProviderUnavailableException';
        this.provider = provider;
    }
}
