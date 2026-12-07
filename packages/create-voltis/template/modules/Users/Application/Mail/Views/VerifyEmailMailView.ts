import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type VerifyEmailMailViewProps = {
    /** The code as the framework shows it, such as "K7QM-4XTP". */
    readonly code: string;

    /** The full address of the page the code is typed into, as the framework built it. */
    readonly verifyUrl: string;

    /** How long the code still works for, such as "15 minutes". */
    readonly worksFor: string;
};

/**
 * The HTML body of the email that carries a verification code: the
 * code, a link that opens the page it is typed into, and a note never
 * to pass the code on.
 *
 * Opening the link verifies nothing: the code is typed into the app by
 * the person who is signed in to the account.
 *
 * It is a whole HTML document by itself, with its few styles written
 * where they apply. An app with several emails moves the frame into a
 * layout its mail views share.
 */
export class VerifyEmailMailView extends MailView<VerifyEmailMailViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>Verify your email address</title>
                </head>
                <body style="margin: 0; padding: 24px; font-family: Arial, sans-serif; line-height: 1.5; color: #0f172a;">
                    <h1 style="font-size: 22px;">Verify your email address</h1>
                    <p>Type this code into the page that asked for it:</p>
                    <p style="margin: 24px 0; font-size: 28px; font-weight: bold; letter-spacing: 4px;">${ this.props.code }</p>
                    <p>If that page is no longer open, <a href="${ this.props.verifyUrl }">open it here</a>.</p>
                    <p style="font-size: 14px; color: #64748b;">
                        The code works once, for ${ this.props.worksFor }. Never share it: nobody will ask you for it. If you
                        did not sign up, you can ignore this email.
                    </p>
                </body>
            </html>
        `;
    }
}
