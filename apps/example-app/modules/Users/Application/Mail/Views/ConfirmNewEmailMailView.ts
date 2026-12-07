import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import { MailLayout } from '@shared/Application/Mail/Views/Layouts/MailLayout';

type ConfirmNewEmailMailViewProps = {
    /** The code as the framework shows it, such as "K7QM-4XTP". */
    readonly code: string;

    /** How long the code still works for, such as "15 minutes". */
    readonly worksFor: string;
};

/**
 * The HTML body of the email that carries the code for a change of
 * email address: the code, and a note that nothing changes unless it
 * is typed in.
 */
export class ConfirmNewEmailMailView extends MailView<ConfirmNewEmailMailViewProps>
{
    public render(): MailLayout
    {
        return new MailLayout({
            title: 'Confirm your new email address',
            content: html`
                <h1 style="margin: 16px 0; font-size: 22px;">Confirm your new email address</h1>
                <p>
                    Someone asked to use this address for their example app account. If that was you, type this code
                    into the page that asked for it:
                </p>
                <p style="margin: 24px 0; font-size: 28px; font-weight: bold; letter-spacing: 4px;">${ this.props.code }</p>
                <p style="font-size: 14px; color: #64748b;">
                    The code works once, for ${ this.props.worksFor }. Never share it: nobody from the example app will
                    ask you for it. If that was not you, you can ignore this email: nothing changes unless the code is
                    typed in.
                </p>
            `,
        });
    }
}
