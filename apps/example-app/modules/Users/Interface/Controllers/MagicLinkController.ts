import { MagicLinks } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { SendSignInLinkRequest } from '@modules/Users/Interface/Requests/SendSignInLinkRequest';
import { UseSignInLinkRequest } from '@modules/Users/Interface/Requests/UseSignInLinkRequest';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

/**
 * Signing in with a link sent by email, in two steps: asking for the
 * link, and using it. A magic link is another way to sign in and
 * nothing more: it works only for an address that is verified, and it
 * changes nothing else about the account.
 */
export class MagicLinkControllerDefinition extends Controller
{
    public static readonly displayName: string = 'MagicLinkController';

    /**
     * The "email me a sign-in link" form posts here. The answer is the
     * same for every address: one with no account, and one that is not
     * verified, are sent nothing.
     */
    public async sendLink(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SendSignInLinkRequest);

        await MagicLinks.send(input.email);

        return context.response.noContent();
    }

    /**
     * The button on the page a magic link opens posts the link's token
     * here, which signs the user in. A link that no longer works is
     * answered as a failed check of the token field.
     */
    public async signIn(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(UseSignInLinkRequest);
        const user = await context.auth.authenticateWithMagicLink(input.token);

        return context.response.json(UserResource.make(user));
    }
}

export const MagicLinkController = bindController(MagicLinkControllerDefinition);
