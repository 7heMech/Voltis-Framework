import { EmailVerificationMail } from 'voltis/auth';
import { text } from 'voltis/mail';
import { ExpiryPhrase } from '@modules/Users/Application/Mail/ExpiryPhrase';
import { VerifyEmailMailView } from '@modules/Users/Application/Mail/Views/VerifyEmailMailView';

/**
 * The email that carries the code a signed-in user types in to prove
 * their address is theirs. The framework sends it when
 * EmailVerification.send() is called, and hands this class the code,
 * when it stops working, and the address of the page it is typed into.
 *
 * The link only opens that page, and carries nothing. The code is what
 * proves the address, and it is checked against the signed-in user's
 * own code, so verifying needs the account's own session and the
 * mailbox together. The email can be read on a phone and the code
 * typed on the computer the person signed up on.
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
            verifyUrl: this.props.verifyUrl,
            worksFor: ExpiryPhrase.until(this.props.expiresAt),
        });
    }

    public override text(): string
    {
        return text`
            Verify your email address

            Type this code into the page that asked for it:
            ${ this.props.code }

            If that page is no longer open, open it here:
            ${ this.props.verifyUrl }

            The code works once, for ${ ExpiryPhrase.until(this.props.expiresAt) }. Never share it: nobody from the example app will ask you for it.
        `;
    }
}
