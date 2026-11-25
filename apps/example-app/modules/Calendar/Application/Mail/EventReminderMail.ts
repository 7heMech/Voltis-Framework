import { Clock, Duration } from 'voltis/datetime';
import { MailAttachment, text } from 'voltis/mail';
import { MailMessage } from '@shared/Application/Mail/MailMessage';
import { EventReminderMailView } from '@modules/Calendar/Application/Mail/Views/EventReminderMailView';
import { ReminderLeadTime } from '@modules/Calendar/Application/Services/ReminderLeadTime';

type EventReminderMailProps = {
    readonly eventId: string;
    readonly title: string;
    readonly minutesUntilStart: number;
};

/**
 * Reminds somebody that an event is about to start. A mail class is built
 * by the framework, so it takes a service through its constructor, and
 * its data arrives as this.props:
 *
 *     await Mail.to(email).send(EventReminderMail, { eventId, title, minutesUntilStart });
 *
 * It builds the link to the event once and uses it in both bodies. Every
 * link a mail builds is a full URL on the app's own address.
 *
 * It can be queued as it is, since its props are plain data:
 *
 *     await Mail.to(email).queue(EventReminderMail, { eventId, title, minutesUntilStart });
 *
 * A queue worker then builds it, so the invite it attaches is made in the
 * worker, when the mail is sent.
 */
export class EventReminderMail extends MailMessage<EventReminderMailProps>
{
    private static readonly ACCENT_COLOUR: string = '#3b82f6';

    public constructor(private readonly leadTime: ReminderLeadTime)
    {
        super();
    }

    public override subject(): string
    {
        return `Reminder: ${ this.props.title } starts ${ this.startsIn }`;
    }

    public override html(): EventReminderMailView
    {
        return new EventReminderMailView({
            title: this.props.title,
            startsIn: this.startsIn,
            eventUrl: this.eventUrl,
            accentColour: EventReminderMail.ACCENT_COLOUR,
        });
    }

    public override text(): string
    {
        return text`
            ${ this.props.title }

            Your event starts ${ this.startsIn }.

            View the event: ${ this.eventUrl }
        `;
    }

    public override attachments(): MailAttachment[]
    {
        return [
            MailAttachment.fromBytes(new TextEncoder().encode(this.calendarInvite), {
                name: 'event.ics',
                mediaType: 'text/calendar',
            }),
        ];
    }

    /** The event as a calendar file, which a mail client offers to add to a calendar. */
    private get calendarInvite(): string
    {
        const startsAt = Clock.now().plus(Duration.ofMinutes(this.props.minutesUntilStart));
        // A calendar file writes a time with no punctuation and no
        // fraction of a second: 20261125T093000Z.
        const startStamp = startsAt.toIso().replace(/[-:]/g, '').replace(/\.\d+/, '');

        return [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Voltis//Example app//EN',
            'BEGIN:VEVENT',
            `UID:event-${ this.props.eventId }@example.com`,
            `DTSTAMP:${ startStamp }`,
            `DTSTART:${ startStamp }`,
            `SUMMARY:${ this.props.title.replace(/[\\;,\r\n]/g, ' ') }`,
            `URL:${ this.eventUrl }`,
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');
    }

    private get startsIn(): string
    {
        return this.leadTime.describe(this.props.minutesUntilStart);
    }

    private get eventUrl(): string
    {
        return this.url(`/calendar/${ this.props.eventId }`);
    }
}
