import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import { MailButton } from '@shared/Application/Mail/Views/Components/MailButton';
import { MailLayout } from '@shared/Application/Mail/Views/Layouts/MailLayout';

type EventReminderMailViewProps = {
    readonly title: string;
    readonly startsIn: string;
    readonly eventUrl: string;
    readonly accentColour: string;
};

/**
 * The HTML body of the event reminder. It returns the app's mail layout
 * built around its own content, as a page's view returns a page layout,
 * and places the app's button component inside that content.
 */
export class EventReminderMailView extends MailView<EventReminderMailViewProps>
{
    public render(): MailLayout
    {
        return new MailLayout({
            title: this.props.title,
            content: html`
                <h1 style="margin: 16px 0; font-size: 22px;">${ this.props.title }</h1>
                <p>Your event starts ${ this.props.startsIn }.</p>
                ${ new MailButton({ label: 'View the event', url: this.props.eventUrl, colour: this.props.accentColour }) }
            `,
        });
    }
}
