import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import { MailButton } from '@shared/Application/Mail/Views/Components/MailButton';
import { MailLayout } from '@shared/Application/Mail/Views/Layouts/MailLayout';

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
 * code, a button that opens the page it is typed into, and a note
 * never to pass the code on.
 *
 * Opening the button's link verifies nothing: the code is typed into
 * the app by the person who is signed in to the account.
 */
export class VerifyEmailMailView extends MailView<VerifyEmailMailViewProps>
{
    private static readonly BUTTON_COLOUR: string = '#3b82f6';

    public render(): MailLayout
    {
        return new MailLayout({
            title: 'Verify your email address',
            content: html`
                <h1 style="margin: 16px 0; font-size: 22px;">Verify your email address</h1>
                <p>Type this code into the page that asked for it:</p>
                <p style="margin: 24px 0; font-size: 28px; font-weight: bold; letter-spacing: 4px;">${ this.props.code }</p>
                <p>If that page is no longer open, this button opens it:</p>
                ${ new MailButton({ label: 'Enter your code', url: this.props.verifyUrl, colour: VerifyEmailMailView.BUTTON_COLOUR }) }
                <p style="font-size: 14px; color: #64748b;">
                    The code works once, for ${ this.props.worksFor }. Never share it: nobody from the example app will
                    ask you for it. If you did not sign up, you can ignore this email.
                </p>
            `,
        });
    }
}
