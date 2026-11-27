import { Service } from '@shared/Application/Services/Service';

/**
 * Says how soon an event starts, in the words a reminder uses: "in 45
 * minutes", "in 2 hours". The reminder mail takes it through its
 * constructor, which is how a mail class reaches a service.
 */
export class ReminderLeadTime extends Service
{
    private static readonly MINUTES_IN_AN_HOUR: number = 60;

    public describe(minutesUntilStart: number): string
    {
        if (minutesUntilStart < ReminderLeadTime.MINUTES_IN_AN_HOUR)
        {
            return `in ${ minutesUntilStart } ${ minutesUntilStart === 1 ? 'minute' : 'minutes' }`;
        }

        const hoursUntilStart = Math.round(minutesUntilStart / ReminderLeadTime.MINUTES_IN_AN_HOUR);

        return `in ${ hoursUntilStart } ${ hoursUntilStart === 1 ? 'hour' : 'hours' }`;
    }
}
