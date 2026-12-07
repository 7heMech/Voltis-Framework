import { Passwords } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { ForgotPasswordRequest } from '@modules/Users/Interface/Requests/ForgotPasswordRequest';
import { ResetPasswordRequest } from '@modules/Users/Interface/Requests/ResetPasswordRequest';

/**
 * Resetting a forgotten password, in two steps: asking for the link,
 * and using it.
 *
 * With `curl`, after the token and cookie jar SignInController's notes
 * describe:
 *
 *     curl -c jar -b jar -X POST -H "X-CSRF-Token: <csrfToken>" -H "Content-Type: application/json" \
 *         -d '{"email":"ada@example.com"}' http://127.0.0.1:8080/action/users/password/reset-link
 *
 * With MAIL_MAILER=log the email is written to the app's log, with its
 * link. The link's token is what the second step sends as `token`.
 */
export class PasswordResetControllerDefinition extends Controller
{
    public static readonly displayName: string = 'PasswordResetController';

    /**
     * The "forgot my password" form posts here. The answer is the same
     * whether or not the address has an account.
     */
    public async sendLink(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ForgotPasswordRequest);

        await Passwords.sendResetLink(input.email);

        return context.response.noContent();
    }

    /**
     * The page a reset link opens posts the new password here. The
     * user is signed out everywhere, and signs in with the new
     * password. A link that no longer works is answered as a failed
     * check of the token field.
     */
    public async reset(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ResetPasswordRequest);

        await Passwords.reset({ token: input.token, password: input.password });

        return context.response.noContent();
    }
}

export const PasswordResetController = bindController(PasswordResetControllerDefinition);
