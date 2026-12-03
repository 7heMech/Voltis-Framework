import { PasswordResetMail } from 'voltis/auth';
import { text } from 'voltis/mail';
import { ExpiryPhrase } from '@modules/Users/Application/Mail/ExpiryPhrase';
import { ResetPasswordMailView } from '@modules/Users/Application/Mail/Views/ResetPasswordMailView';

/**
 * The email that carries a password reset link. The framework sends it
 * when Passwords.sendResetLink() is called with a user's address: it
 * makes the link, and hands this class the link's address and when the
 * link stops working. This class writes the email around them.
 *
 * It extends the framework's base for this email, which fixes its
 * props, and UsersModule names it in Auth.configure(). The wording and
 * the HTML are this app's own to change.
 */
export class ResetPasswordMail extends PasswordResetMail
{
    public override subject(): string
    {
        return 'Reset your password';
    }

    public override html(): ResetPasswordMailView
    {
        return new ResetPasswordMailView({
            resetUrl: this.props.resetUrl,
            worksFor: ExpiryPhrase.until(this.props.expiresAt),
        });
    }

    public override text(): string
    {
        return text`
            Reset your password

            Somebody asked to reset the password of your account. Choose a new one with this link:
            ${ this.props.resetUrl }

            The link works once, for ${ ExpiryPhrase.until(this.props.expiresAt) }. If you did not ask for it, you can ignore this email.
        `;
    }
}
