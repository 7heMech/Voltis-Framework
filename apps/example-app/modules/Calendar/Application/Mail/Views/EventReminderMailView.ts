import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type EventReminderMailViewProps = {
    readonly title: string;
    readonly startsIn: string;
    readonly eventUrl: string;
    readonly accentColour: string;
};

/**
 * The HTML body of the event reminder. Its fixed styles are written in
 * the template, and the one style that is a value, the button's colour,
 * goes through styles(), which checks it. The logo is carried inside the
 * email by embed(), so it shows without the mail client loading anything
 * from the web.
 */
export class EventReminderMailView extends MailView<EventReminderMailViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <title>${ this.props.title }</title>
                </head>
                <body style="margin: 0; padding: 24px; font-family: Arial, sans-serif; color: #0f172a;">
                    <img src="${ this.embed('public/img/logo.png') }" alt="Example app" width="48" height="48">
                    <h1 style="margin: 0 0 16px; font-size: 22px;">${ this.props.title }</h1>
                    <p>Your event starts ${ this.props.startsIn }.</p>
                    <p>
                        <a
                            href="${ this.props.eventUrl }"
                            style="display: inline-block; padding: 12px 20px; border-radius: 6px; color: #ffffff; text-decoration: none; ${ this.styles({ backgroundColor: this.props.accentColour }) }"
                        >View the event</a>
                    </p>
                    <p style="font-size: 12px; color: #64748b;">
                        Sent by <a href="${ this.url('/') }">the example app</a>.
                    </p>
                </body>
            </html>
        `;
    }
}
