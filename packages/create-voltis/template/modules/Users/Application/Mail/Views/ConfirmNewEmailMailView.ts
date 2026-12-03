import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type ConfirmNewEmailMailViewProps = {
    /** The code as the framework shows it, such as "K7QM-4XTP". */
    readonly code: string;

    /** How long the code still works for, such as "15 minutes". */
    readonly worksFor: string;
};

/**
 * The HTML body of the email that carries the code for a change of
 * email address. It goes to an address the account does not have yet,
 * so it says what the code is for and names nothing about the account.
 *
 * It is a whole HTML document by itself, with its few styles written
 * where they apply. An app with several emails moves the frame into a
 * layout its mail views share.
 */
export class ConfirmNewEmailMailView extends MailView<ConfirmNewEmailMailViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>Confirm your new email address</title>
                </head>
                <body style="margin: 0; padding: 24px; font-family: Arial, sans-serif; line-height: 1.5; color: #0f172a;">
                    <h1 style="font-size: 22px;">Confirm your new email address</h1>
                    <p>
                        Someone asked to use this address for their account. If that was you, type this code into the
                        page that asked for it:
                    </p>
                    <p style="margin: 24px 0; font-size: 28px; font-weight: bold; letter-spacing: 4px;">${ this.props.code }</p>
                    <p style="font-size: 14px; color: #64748b;">
                        The code works once, for ${ this.props.worksFor }. Never share it: nobody will ask you for it. If
                        that was not you, you can ignore this email: nothing changes unless the code is typed in.
                    </p>
                </body>
            </html>
        `;
    }
}
