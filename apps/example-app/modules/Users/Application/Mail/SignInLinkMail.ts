import { MagicLinkMail } from 'voltis/auth';
import { text } from 'voltis/mail';
import { ExpiryPhrase } from '@modules/Users/Application/Mail/ExpiryPhrase';
import { SignInLinkMailView } from '@modules/Users/Application/Mail/Views/SignInLinkMailView';

/**
 * The email that carries a magic sign-in link. The framework sends it
 * when MagicLinks.send() is called with the address of a user whose
 * address is verified. The link signs its user in, once, and changes
 * nothing else about their account.
 */
export class SignInLinkMail extends MagicLinkMail
{
    public override subject(): string
    {
        return 'Your sign-in link';
    }

    public override html(): SignInLinkMailView
    {
        return new SignInLinkMailView({
            signInUrl: this.props.signInUrl,
            worksFor: ExpiryPhrase.until(this.props.expiresAt),
        });
    }

    public override text(): string
    {
        return text`
            Sign in to the example app

            Sign in with this link. No password is needed:
            ${ this.props.signInUrl }

            The link works once, for ${ ExpiryPhrase.until(this.props.expiresAt) }. If you did not ask for it, you can ignore this email.
        `;
    }
}
