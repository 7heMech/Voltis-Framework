import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * The value of a response's `Date` header, formatted once for each second.
 * The header is written in whole seconds (IMF-fixdate), so every instant
 * within one second gives the same text, and a server answering thousands
 * of requests a second formats it once a second rather than once a request.
 *
 * The caller passes the instant, read from `Clock`, so a test that sets the
 * clock still sees the header follow it, backwards as well as forwards.
 */
export class DateHeaderValueCache
{
    public static readonly displayName: string = "DateHeaderValueCache";

    private static readonly MILLISECONDS_PER_SECOND: number = 1000;

    // Null until the first value is formatted.
    private cachedValue: { readonly epochSecond: number; readonly headerValue: string } | null = null;

    /**
     * The `Date` header's value for `instant`: the value formatted earlier
     * when it was for the same whole second, and a newly formatted one
     * otherwise.
     */
    public valueAt(instant: Instant): string
    {
        const epochSecond = Math.floor(instant.toEpochMilliseconds() / DateHeaderValueCache.MILLISECONDS_PER_SECOND);

        if (this.cachedValue === null || this.cachedValue.epochSecond !== epochSecond)
        {
            this.cachedValue = { epochSecond: epochSecond, headerValue: instant.toHttpDate() };
        }

        return this.cachedValue.headerValue;
    }
}
