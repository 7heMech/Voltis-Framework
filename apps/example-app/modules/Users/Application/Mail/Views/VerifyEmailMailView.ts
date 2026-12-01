import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import { MailLayout } from '@shared/Application/Mail/Views/Layouts/MailLayout';

type VerifyEmailMailViewProps = {
    /** The code as the framework shows it, such as "K7QM-4XTP". */
    readonly code: string;

    /** How long the code still works for, such as "15 minutes". */
    readonly worksFor: string;
};

/**
 * The HTML body of the email that carries a verification code. The
 * code is typed into the app by the person who is signed in to the
 * account, so the email holds no link, and tells its reader never to
 * pass the code on.
 */
export class VerifyEmailMailView extends MailView<VerifyEmailMailViewProps>
{
    public render(): MailLayout
    {
        return new MailLayout({
            title: 'Verify your email address',
            content: html`
                <h1 style="margin: 16px 0; font-size: 22px;">Verify your email address</h1>
                <p>Type this code into the page that asked for it:</p>
                <p style="margin: 24px 0; font-size: 28px; font-weight: bold; letter-spacing: 4px;">${ this.props.code }</p>
                <p style="font-size: 14px; color: #64748b;">
                    The code works once, for ${ this.props.worksFor }. Never share it: nobody from the example app will
                    ask you for it. If you did not sign up, you can ignore this email.
                </p>
            `,
        });
    }
}
