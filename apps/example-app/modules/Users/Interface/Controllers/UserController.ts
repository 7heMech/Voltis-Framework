import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

/**
 * The signed-in user's own account. Its routes are behind the auth
 * group, so a visitor who is not signed in never reaches an action
 * here.
 */
export class UserControllerDefinition extends Controller
{
    public static readonly displayName: string = 'UserController';

    /** Who is signed in. The web group's middleware loaded them as the request arrived. */
    public async current(context: Context): Promise<HttpResponse>
    {
        return context.response.json(UserResource.make(context.auth.userOrFail()));
    }
}

export const UserController = bindController(UserControllerDefinition);
