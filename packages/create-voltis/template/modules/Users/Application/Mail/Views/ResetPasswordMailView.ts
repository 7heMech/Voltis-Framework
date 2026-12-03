import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type ResetPasswordMailViewProps = {
    /** The reset link's full address, as the framework built it. */
    readonly resetUrl: string;

    /** How long the link still works for, such as "10 minutes". */
    readonly worksFor: string;
};

/**
 * The HTML body of the password reset email: a heading, the link and a
 * note of how long the link works for.
 *
 * Opening the link does nothing by itself: it opens the app's reset
 * page, and that page's form is what uses the link. A mail scanner that
 * follows every link in an email therefore uses none up.
 *
 * It is a whole HTML document by itself, with its few styles written
 * where they apply. An app with several emails moves the frame into a
 * layout its mail views share.
 */
export class ResetPasswordMailView extends MailView<ResetPasswordMailViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>Reset your password</title>
                </head>
                <body style="margin: 0; padding: 24px; font-family: Arial, sans-serif; line-height: 1.5; color: #0f172a;">
                    <h1 style="font-size: 22px;">Reset your password</h1>
                    <p>Somebody asked to reset the password of your account.</p>
                    <p><a href="${ this.props.resetUrl }">Choose a new password</a></p>
                    <p style="font-size: 14px; color: #64748b;">
                        This link works once, for ${ this.props.worksFor }. If you did not ask for it, you can ignore this email.
                    </p>
                </body>
            </html>
        `;
    }
}
