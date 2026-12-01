import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import { MailButton } from '@shared/Application/Mail/Views/Components/MailButton';
import { MailLayout } from '@shared/Application/Mail/Views/Layouts/MailLayout';

type ResetPasswordMailViewProps = {
    /** The reset link's full address, as the framework built it. */
    readonly resetUrl: string;

    /** How long the link still works for, such as "10 minutes". */
    readonly worksFor: string;
};

/**
 * The HTML body of the password reset email: a heading, one button and
 * a note of how long the link works for, on the app's mail layout.
 *
 * Opening the link does nothing by itself: it opens the app's reset
 * page, and that page's form is what uses the link. A mail scanner that
 * follows every link in an email therefore uses none up.
 */
export class ResetPasswordMailView extends MailView<ResetPasswordMailViewProps>
{
    private static readonly BUTTON_COLOUR: string = '#3b82f6';

    public render(): MailLayout
    {
        return new MailLayout({
            title: 'Reset your password',
            content: html`
                <h1 style="margin: 16px 0; font-size: 22px;">Reset your password</h1>
                <p>Somebody asked to reset the password of your account. Choose a new one with this button:</p>
                ${ new MailButton({ label: 'Choose a new password', url: this.props.resetUrl, colour: ResetPasswordMailView.BUTTON_COLOUR }) }
                <p style="font-size: 14px; color: #64748b;">
                    This link works once, for ${ this.props.worksFor }. If you did not ask for it, you can ignore this email.
                </p>
            `,
        });
    }
}
