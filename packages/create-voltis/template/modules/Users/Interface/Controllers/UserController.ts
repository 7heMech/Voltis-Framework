import { Auth } from 'voltis/auth';
import { ApplicationEnvironment, config } from 'voltis/config';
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
     * Whether the app's sign-in is set up, which a page asks before it
     * asks anything else. Its route is outside the web group, so it
     * answers while the app has no database and no session table.
     *
     * Outside production it names each thing that is missing, with the
     * command that puts it right, for the set-up page. In production it
     * says only yes or no: a table's or a column's name is nothing a
     * visitor should be told.
     */
    public async setup(context: Context): Promise<HttpResponse>
    {
        const status = await Auth.installationStatus();
        const isProduction = config.getOrFail<string>('app.environment') === ApplicationEnvironment.PRODUCTION;

        const setup: AuthSetupJson = isProduction
            ? { installed: status.installed, steps: [] }
            : AuthSetupResource.make(status);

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
