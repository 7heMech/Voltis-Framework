import { AppException } from 'voltis/exceptions';

// A calendar provider the app has no adapter for. SyncCalendarJob can never
// succeed for one, however often it runs, so the job kernel's handler,
// UnsupportedCalendarProviderJobExceptionHandler, drops the job rather than
// retrying it.
export class UnsupportedCalendarProviderException extends AppException
{
    public static override readonly displayName: string = 'UnsupportedCalendarProviderException';

    public readonly provider: string;

    public constructor(provider: string)
    {
        super(`The calendar provider '${provider}' is not supported: the app syncs only 'google'.`);
        this.name = 'UnsupportedCalendarProviderException';
        this.provider = provider;
    }
}
