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
     * was sent a moment ago, or `already-verified`.
     */
    public async send(context: Context): Promise<HttpResponse>
    {
        const outcome = await EmailVerification.send(context.auth.userOrFail());

        return context.response.json({ outcome: outcome });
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
