import { FirstPasswordMail } from 'voltis/auth';
import { text } from 'voltis/mail';
import { ExpiryPhrase } from '@modules/Users/Application/Mail/ExpiryPhrase';
import { SetYourPasswordMailView } from '@modules/Users/Application/Mail/Views/SetYourPasswordMailView';

/**
 * The email that lets a person set the first password of an account
 * somebody made for them. The framework sends it when the app's own
 * code calls Passwords.sendFirstPasswordLink(): no visitor's form can
 * ask for one. Its link lasts a day, since the person may not open the
 * email for hours.
 */
export class SetYourPasswordMail extends FirstPasswordMail
{
    public override subject(): string
    {
        return 'Set your password';
    }

    public override html(): SetYourPasswordMailView
    {
        return new SetYourPasswordMailView({
            setPasswordUrl: this.props.setPasswordUrl,
            worksFor: ExpiryPhrase.until(this.props.expiresAt),
        });
    }

    public override text(): string
    {
        return text`
            An account was made for you

            An account on the example app was made for you. Set its password with this link:
            ${ this.props.setPasswordUrl }

            The link works once, for ${ ExpiryPhrase.until(this.props.expiresAt) }.
        `;
    }
}
