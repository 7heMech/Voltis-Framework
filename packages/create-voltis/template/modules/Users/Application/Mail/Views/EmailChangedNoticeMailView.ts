import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type EmailChangedNoticeMailViewProps = {
    /** The address the change gave the account. */
    readonly newEmail: string;

    /** When the address was changed, as text, such as "2026-12-02T14:05:00Z". */
    readonly changedAt: string;
};

/**
 * The HTML body of the notice that an account's email address was
 * changed: the new address, when it changed, and what to do if the
 * reader did not make the change.
 *
 * It is a whole HTML document by itself, with its few styles written
 * where they apply. An app with several emails moves the frame into a
 * layout its mail views share.
 */
export class EmailChangedNoticeMailView extends MailView<EmailChangedNoticeMailViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>Your email address was changed</title>
                </head>
                <body style="margin: 0; padding: 24px; font-family: Arial, sans-serif; line-height: 1.5; color: #0f172a;">
                    <h1 style="font-size: 22px;">Your email address was changed</h1>
                    <p>
                        The email address of your account was changed to <strong>${ this.props.newEmail }</strong>, at
                        ${ this.props.changedAt }.
                    </p>
                    <p>
                        From now on, sign-in and every email about the account use the new address. This address is no
                        longer on the account.
                    </p>
                    <p style="font-size: 14px; color: #64748b;">
                        If you did not make this change, someone else may have got into your account. Contact support
                        straight away.
                    </p>
                </body>
            </html>
        `;
    }
}
