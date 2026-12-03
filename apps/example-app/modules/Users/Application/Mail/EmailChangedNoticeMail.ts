import { EmailChangeNoticeMail } from 'voltis/auth';
import { text } from 'voltis/mail';
import { EmailChangedNoticeMailView } from '@modules/Users/Application/Mail/Views/EmailChangedNoticeMailView';

/**
 * The notice that an account's email address was changed. The
 * framework sends it to the address the account had before, when that
 * address had been verified, and hands this class the new address and
 * the time of the change.
 *
 * It is how an owner learns of a change they did not make, so it says
 * what to do in that case.
 */
export class EmailChangedNoticeMail extends EmailChangeNoticeMail
{
    public override subject(): string
    {
        return 'Your email address was changed';
    }

    public override html(): EmailChangedNoticeMailView
    {
        return new EmailChangedNoticeMailView({
            newEmail: this.props.newEmail,
            changedAt: this.props.changedAt.toIso({ precision: 'seconds' }),
        });
    }

    public override text(): string
    {
        return text`
            Your email address was changed

            The email address of your example app account was changed to ${ this.props.newEmail }, at ${ this.props.changedAt.toIso({ precision: 'seconds' }) }.

            From now on, sign-in and every email about the account use the new address. This address is no longer on the account.

            If you did not make this change, someone else may have got into your account. Contact support straight away.
        `;
    }
}
