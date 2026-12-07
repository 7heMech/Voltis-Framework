import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type SetYourPasswordMailViewProps = {
    /** The link's full address, as the framework built it. */
    readonly setPasswordUrl: string;

    /** How long the link still works for, such as "24 hours". */
    readonly worksFor: string;
};

/**
 * The HTML body of the email that lets a person set the first password
 * of an account somebody made for them: a heading, the link and a note
 * of how long the link works for.
 *
 * It is a whole HTML document by itself, with its few styles written
 * where they apply. An app with several emails moves the frame into a
 * layout its mail views share.
 */
export class SetYourPasswordMailView extends MailView<SetYourPasswordMailViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>Set your password</title>
                </head>
                <body style="margin: 0; padding: 24px; font-family: Arial, sans-serif; line-height: 1.5; color: #0f172a;">
                    <h1 style="font-size: 22px;">An account was made for you</h1>
                    <p>An account was made for you. Choose the password you will sign in with:</p>
                    <p><a href="${ this.props.setPasswordUrl }">Set your password</a></p>
                    <p style="font-size: 14px; color: #64748b;">
                        This link works once, for ${ this.props.worksFor }.
                    </p>
                </body>
            </html>
        `;
    }
}
