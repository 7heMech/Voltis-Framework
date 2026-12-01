import { EmailVerification } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { VerifyEmailRequest } from '@modules/Users/Interface/Requests/VerifyEmailRequest';

/**
 * Verifying the signed-in user's email address with the code that was
 * mailed to it. Both routes are behind the auth group, and both pass
 * the signed-in user: an address is verified only from the account's
 * own session.
 */
export class EmailVerificationControllerDefinition extends Controller
{
    public static readonly displayName: string = 'EmailVerificationController';

    /**
     * The "send me a new code" button posts here. The answer says what
     * happened, so the page can: `requested`, `too-soon` when a code
     * was sent a moment ago, `already-verified`, or `send-failed` when
     * the email is sent inside the request and the mail server could
     * not take it, after which the button can be pressed again at once.
     * Only the outcome is sent: why a send failed is for the server's
     * log, which the framework has already written.
     */
    public async send(context: Context): Promise<HttpResponse>
    {
        const sent = await EmailVerification.send(context.auth.userOrFail());

        return context.response.json({ outcome: sent.outcome });
    }

    /**
     * The page where the user types their code in posts here. A code
     * that does not pass is answered as a failed check of the code
     * field, which says whether to try again or ask for a new code.
     */
    public async verify(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(VerifyEmailRequest);

        await EmailVerification.verify(context.auth.userOrFail(), input.code);

        return context.response.noContent();
    }
}

export const EmailVerificationController = bindController(EmailVerificationControllerDefinition);
