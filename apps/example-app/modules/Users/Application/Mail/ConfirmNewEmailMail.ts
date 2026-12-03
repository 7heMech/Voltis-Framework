import { EmailChangeCodeMail } from 'voltis/auth';
import { text } from 'voltis/mail';
import { ExpiryPhrase } from '@modules/Users/Application/Mail/ExpiryPhrase';
import { ConfirmNewEmailMailView } from '@modules/Users/Application/Mail/Views/ConfirmNewEmailMailView';

/**
 * The email that carries the code for a change of email address. The
 * framework sends it to the new address when a signed-in user asks for
 * the change, and when they ask for a new code, and hands this class
 * the code and when it stops working.
 *
 * It goes to an address the account does not have yet, which is not
 * the user's own if they mistyped it. So it says what the code is for
 * and names nothing about the account.
 */
export class ConfirmNewEmailMail extends EmailChangeCodeMail
{
    public override subject(): string
    {
        return 'Confirm your new email address';
    }

    public override html(): ConfirmNewEmailMailView
    {
        return new ConfirmNewEmailMailView({
            code: this.props.code,
            worksFor: ExpiryPhrase.until(this.props.expiresAt),
        });
    }

    public override text(): string
    {
        return text`
            Confirm your new email address

            Someone asked to use this address for their example app account. If that was you, type this code into the page that asked for it:
            ${ this.props.code }

            The code works once, for ${ ExpiryPhrase.until(this.props.expiresAt) }. Never share it: nobody from the example app will ask you for it.

            If that was not you, you can ignore this email. Nothing changes unless the code is typed in.
        `;
    }
}
