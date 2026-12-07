import { Clock } from 'voltis/datetime';
import type { Instant } from 'voltis/datetime';

/**
 * Says how long a link or a code still works for, as an email tells
 * its reader: "10 minutes", "1 hour", "24 hours". The framework hands
 * each auth email the time its link or code stops working, and an
 * email reads better with how long that is from now.
 */
export class ExpiryPhrase
{
    private static readonly MINUTES_IN_AN_HOUR: number = 60;

    private static readonly MILLISECONDS_IN_A_MINUTE: number = 60_000;

    public static until(expiresAt: Instant): string
    {
        const millisecondsLeft = expiresAt.toEpochMilliseconds() - Clock.now().toEpochMilliseconds();
        const minutesLeft = Math.max(1, Math.round(millisecondsLeft / ExpiryPhrase.MILLISECONDS_IN_A_MINUTE));

        if (minutesLeft < ExpiryPhrase.MINUTES_IN_AN_HOUR)
        {
            return minutesLeft === 1 ? '1 minute' : `${ minutesLeft } minutes`;
        }

        const hoursLeft = Math.round(minutesLeft / ExpiryPhrase.MINUTES_IN_AN_HOUR);

        return hoursLeft === 1 ? '1 hour' : `${ hoursLeft } hours`;
    }
}
