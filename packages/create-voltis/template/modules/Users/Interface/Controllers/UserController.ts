import { Auth } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { ChangePasswordRequest } from '@modules/Users/Interface/Requests/ChangePasswordRequest';
import type { AuthSetupJson } from '@modules/Users/Interface/Resources/AuthSetupJson';
import { AuthSetupResource } from '@modules/Users/Interface/Resources/AuthSetupResource';
import type { CurrentUserJson } from '@modules/Users/Interface/Resources/CurrentUserJson';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

/**
 * What every page asks first, whether sign-in is set up and who is
 * signed in, and the signed-in user's own account.
 */
export class UserControllerDefinition extends Controller
{
    public static readonly displayName: string = 'UserController';

    /**
     * Whether the app's sign-in is set up, and what is left to do: each
     * thing that is missing, with the command that puts it right, for the
     * set-up guide a development build shows. Its route is outside the
     * web group, so it answers while the app has no database and no
     * session table, and it is registered outside production only, since
     * a table's or a column's name is nothing a visitor should be told.
     *
     * TODO (before launch): once sign-in is set up, delete the set-up
     * guide, this action with it. AuthSetupGuide.vue, in
     * modules/Users/resources/pages/, lists every piece.
     */
    public async setup(context: Context): Promise<HttpResponse>
    {
        const setup: AuthSetupJson = AuthSetupResource.make(await Auth.installationStatus());

        return context.response.json(setup);
    }

    /**
     * Who the page's requests act as: the signed-in user, or null for a
     * visitor who is not signed in. The web group's middleware loaded
     * them as the request arrived.
     */
    public async current(context: Context): Promise<HttpResponse>
    {
        const currentUser: CurrentUserJson = { user: UserResource.make(context.user) };

        return context.response.json(currentUser);
    }

    /**
     * The profile page's "change my password" form posts here. The
     * user's other devices are signed out, and this one stays signed
     * in. A wrong current password is answered as a failed check of
     * that field.
     */
    public async changePassword(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ChangePasswordRequest);

        await context.auth.changePassword({ currentPassword: input.currentPassword, password: input.password });

        return context.response.noContent();
    }
}

export const UserController = bindController(UserControllerDefinition);
