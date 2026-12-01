import { EmailVerificationMail } from 'voltis/auth';
import { text } from 'voltis/mail';
import { ExpiryPhrase } from '@modules/Users/Application/Mail/ExpiryPhrase';
import { VerifyEmailMailView } from '@modules/Users/Application/Mail/Views/VerifyEmailMailView';

/**
 * The email that carries the code a signed-in user types in to prove
 * their address is theirs. The framework sends it when
 * EmailVerification.send() is called, and hands this class the code
 * and when it stops working.
 *
 * The email holds a code and no link, so verifying needs the account's
 * own session and the mailbox together.
 */
export class VerifyEmailMail extends EmailVerificationMail
{
    public override subject(): string
    {
        return 'Your verification code';
    }

    public override html(): VerifyEmailMailView
    {
        return new VerifyEmailMailView({
            code: this.props.code,
            worksFor: ExpiryPhrase.until(this.props.expiresAt),
        });
    }

    public override text(): string
    {
        return text`
            Verify your email address

            Type this code into the page that asked for it:
            ${ this.props.code }

            The code works once, for ${ ExpiryPhrase.until(this.props.expiresAt) }. Never share it: nobody from the example app will ask you for it.
        `;
    }
}
