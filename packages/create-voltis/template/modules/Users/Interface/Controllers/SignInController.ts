import { Auth, EmailVerification } from 'voltis/auth';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { SignInRequest } from '@modules/Users/Interface/Requests/SignInRequest';
import { SignUpRequest } from '@modules/Users/Interface/Requests/SignUpRequest';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

/**
 * Signing up, in and out. Each route is in the web group, so each
 * request carries the session's CSRF token, which a page's own script
 * sends by itself through voltis/client. Signing in and out give the
 * session a new token, which each answer carries in its X-CSRF-Token
 * header, and the client keeps.
 */
export class SignInControllerDefinition extends Controller
{
    public static readonly displayName: string = 'SignInController';

    /**
     * Creates the user, signs them in, then mails them the code that
     * verifies their address. An address that is already a user's is
     * answered as a failed check of the email field.
     *
     * A code that could not be mailed does not fail the sign-up: the
     * account is made and signed in by then, and the verify page's
     * "send me a new code" button asks for another.
     */
    public async signUp(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SignUpRequest);
        const user = await Auth.createUser({
            email: input.email,
            password: input.password,
            firstName: input.firstName,
            lastName: input.lastName,
        });

        const signedInUser = await context.auth.establishSession(user);

        await EmailVerification.send(signedInUser);

        return context.response.json(UserResource.make(signedInUser), HttpStatus.CREATED);
    }

    /**
     * Checks the address and the password, and signs the user in. A
     * sign-in that fails has one answer, whatever the reason.
     */
    public async signIn(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SignInRequest);
        const user = await context.auth.authenticate(input);

        return context.response.json(UserResource.make(user));
    }

    public async signOut(context: Context): Promise<HttpResponse>
    {
        await context.auth.invalidateSession();

        return context.response.noContent();
    }
}

export const SignInController = bindController(SignInControllerDefinition);
