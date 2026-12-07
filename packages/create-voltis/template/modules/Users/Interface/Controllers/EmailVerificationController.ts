import { EmailVerification } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { VerifyEmailRequest } from '@modules/Users/Interface/Requests/VerifyEmailRequest';
import { VerificationCodeResource } from '@modules/Users/Interface/Resources/VerificationCodeResource';
import type { VerificationSendJson } from '@modules/Users/Interface/Resources/VerificationSendJson';

/**
 * Verifying the signed-in user's email address with the code that was
 * mailed to it. Every route is behind the auth group, and each passes
 * the signed-in user: an address is verified only from the account's
 * own session.
 */
export class EmailVerificationControllerDefinition extends Controller
{
    public static readonly displayName: string = 'EmailVerificationController';

    /**
     * The verify page's "Send me a code" and "Send a new code" buttons
     * post here. The answer says what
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
        const answer: VerificationSendJson = { outcome: sent.outcome };

        return context.response.json(answer);
    }

    /**
     * The verify page asks how the user's code stands: the answer is
     * its state, or null when there is nothing to show. Its
     * `codeState` is `send-failed` when the email could not be sent,
     * by the request that asked for it or by a queue worker, which
     * is how the page learns that a code is not on its way. null
     * means no code was asked for, the address is verified, or a
     * queue worker has not sent the code yet.
     */
    public async codeStatus(context: Context): Promise<HttpResponse>
    {
        const codeStatus = await EmailVerification.codeStatus(context.auth.userOrFail());

        return context.response.json({ verificationCode: VerificationCodeResource.make(codeStatus) });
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
