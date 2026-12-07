import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { ChangeEmailRequest } from '@modules/Users/Interface/Requests/ChangeEmailRequest';
import { ConfirmEmailChangeRequest } from '@modules/Users/Interface/Requests/ConfirmEmailChangeRequest';
import type { EmailChangeOutcomeJson } from '@modules/Users/Interface/Resources/EmailChangeOutcomeJson';
import { PendingEmailChangeResource } from '@modules/Users/Interface/Resources/PendingEmailChangeResource';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

/**
 * Changing the signed-in user's own email address. The address in use
 * stays until the new one is proven: the user asks, with their current
 * password, a code goes to the new address, and the address changes
 * when they type that code in. Until then the change waits, and the
 * account page can show it, have a new code sent, or cancel it.
 *
 * Every route is behind the auth group. None works while someone is
 * signed in as another user, apart from reading the change that waits.
 */
export class EmailChangeControllerDefinition extends Controller
{
    public static readonly displayName: string = 'EmailChangeController';

    /**
     * The "change my email address" form posts the new address and the
     * current password here. The answer says what happened, so the
     * page can: `requested`, `too-soon` when a code for a change was
     * sent a moment ago, or `send-failed` when the email is sent
     * inside the request and the mail server could not take it. Only
     * the outcome is sent: why a send failed is for the server's log,
     * which the framework has already written. The change is kept
     * either way, so the page can offer to send the code again.
     *
     * A wrong password, the address the account already has, and an
     * address another account has are each answered as a failed check
     * of that field.
     */
    public async request(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ChangeEmailRequest);
        const requested = await context.auth.requestEmailChange({ email: input.email, currentPassword: input.currentPassword });

        const answer: EmailChangeOutcomeJson = { outcome: requested.outcome };

        return context.response.json(answer);
    }

    /**
     * The user types in the code that was sent to the new address. The
     * address changes, already verified, and the answer is the user as
     * they now are. A code that does not pass is answered as a failed
     * check of the code field, which says whether to try again or ask
     * for a new code.
     */
    public async confirm(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ConfirmEmailChangeRequest);
        const user = await context.auth.confirmEmailChange(input.code);

        return context.response.json(UserResource.make(user));
    }

    /**
     * The account page asks whether a change is waiting for its code:
     * the answer is the change, or null. It is kept for two days from
     * its newest code, so it is here after a reload, on another
     * device, and after its code has run out. Its `codeState` is
     * `send-failed` when the email could not be sent, by the request
     * or by a queue worker, which is how the page learns of it.
     */
    public async pending(context: Context): Promise<HttpResponse>
    {
        const pendingChange = await context.auth.pendingEmailChange();

        return context.response.json({ pendingEmailChange: PendingEmailChangeResource.make(pendingChange) });
    }

    /**
     * The profile page's "Send a new code" button posts here, which
     * reads "Try again" after a send that failed. A new code goes to
     * the address the waiting change is to, and no password is asked
     * for. The answer is the outcome alone: `requested`,
     * `nothing-pending`, `too-soon` or `send-failed`.
     */
    public async resend(context: Context): Promise<HttpResponse>
    {
        const resent = await context.auth.resendEmailChangeCode();

        const answer: EmailChangeOutcomeJson = { outcome: resent.outcome };

        return context.response.json(answer);
    }

    /** The "I am not changing it any more" button posts here. */
    public async cancel(context: Context): Promise<HttpResponse>
    {
        await context.auth.cancelEmailChange();

        return context.response.noContent();
    }
}

export const EmailChangeController = bindController(EmailChangeControllerDefinition);
