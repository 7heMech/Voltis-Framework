import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import { MailButton } from '@shared/Application/Mail/Views/Components/MailButton';
import { MailLayout } from '@shared/Application/Mail/Views/Layouts/MailLayout';

type SignInLinkMailViewProps = {
    /** The magic link's full address, as the framework built it. */
    readonly signInUrl: string;

    /** How long the link still works for, such as "10 minutes". */
    readonly worksFor: string;
};

/**
 * The HTML body of the magic sign-in email: a heading, one button and a
 * note of how long the link works for, on the app's mail layout.
 *
 * Opening the link does nothing by itself: it opens a page of the
 * app's, and that page's button is what signs the person in.
 */
export class SignInLinkMailView extends MailView<SignInLinkMailViewProps>
{
    private static readonly BUTTON_COLOUR: string = '#3b82f6';

    public render(): MailLayout
    {
        return new MailLayout({
            title: 'Your sign-in link',
            content: html`
                <h1 style="margin: 16px 0; font-size: 22px;">Sign in to the example app</h1>
                <p>Sign in with this button. No password is needed:</p>
                ${ new MailButton({ label: 'Sign in', url: this.props.signInUrl, colour: SignInLinkMailView.BUTTON_COLOUR }) }
                <p style="font-size: 14px; color: #64748b;">
                    This link works once, for ${ this.props.worksFor }. If you did not ask for it, you can ignore this email.
                </p>
            `,
        });
    }
}
