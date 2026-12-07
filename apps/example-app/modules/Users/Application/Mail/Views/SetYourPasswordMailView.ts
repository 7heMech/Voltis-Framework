import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import { MailButton } from '@shared/Application/Mail/Views/Components/MailButton';
import { MailLayout } from '@shared/Application/Mail/Views/Layouts/MailLayout';

type SetYourPasswordMailViewProps = {
    /** The first-password link's full address, as the framework built it. */
    readonly setPasswordUrl: string;

    /** How long the link still works for, such as "10 minutes". */
    readonly worksFor: string;
};

/**
 * The HTML body of the email that lets a person set the first password
 * of an account made for them: a heading, one button and a note of how
 * long the link works for, on the app's mail layout.
 */
export class SetYourPasswordMailView extends MailView<SetYourPasswordMailViewProps>
{
    private static readonly BUTTON_COLOUR: string = '#3b82f6';

    public render(): MailLayout
    {
        return new MailLayout({
            title: 'Set your password',
            content: html`
                <h1 style="margin: 16px 0; font-size: 22px;">An account was made for you</h1>
                <p>An account on the example app was made for you. Set its password with this button:</p>
                ${ new MailButton({ label: 'Set your password', url: this.props.setPasswordUrl, colour: SetYourPasswordMailView.BUTTON_COLOUR }) }
                <p style="font-size: 14px; color: #64748b;">
                    This link works once, for ${ this.props.worksFor }.
                </p>
            `,
        });
    }
}
