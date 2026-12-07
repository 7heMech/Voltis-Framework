import { Auth, Passwords } from 'voltis/auth';
import { db, sql } from 'voltis/database';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';
import { CreateUserRequest } from '@modules/Users/Interface/Requests/CreateUserRequest';
import { ReplaceEmailRequest } from '@modules/Users/Interface/Requests/ReplaceEmailRequest';
import type { CreatedUserJson } from '@modules/Users/Interface/Resources/AdminUserJson';
import { AdminUserResource } from '@modules/Users/Interface/Resources/AdminUserResource';
import type { AdminUserRow } from '@modules/Users/Interface/Resources/AdminUserResource';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

/**
 * What an admin does to the app's users: lists them, makes an account
 * for someone, and replaces a user's email address. Every route is
 * behind RequireAdminMiddleware. Signing in as a user is
 * ImpersonationController's.
 */
export class AdminUsersControllerDefinition extends Controller
{
    public static readonly displayName: string = 'AdminUsersController';

    /** How many users the list shows. A real admin page would page through them. */
    private static readonly LIST_SIZE: number = 50;

    /**
     * The newest users. It reads the table through the query builder,
     * which leaves a retired user out, and selects the columns it shows:
     * the password hash is read only as a yes or no.
     */
    public async index(context: Context): Promise<HttpResponse>
    {
        const listedUsers = await db().from(users)
            .select(
                users.id,
                users.email,
                users.firstName,
                users.lastName,
                users.isAdmin,
                sql<boolean>`${users.emailVerifiedAt} is not null`.as('isEmailVerified'),
                sql<boolean>`${users.passwordHash} is not null`.as('hasPassword')
            )
            .orderBy(users.id.desc())
            .limit(AdminUsersControllerDefinition.LIST_SIZE)
            .get();

        return context.response.json({ users: AdminUserResource.collection(listedUsers) });
    }

    /**
     * Makes an account for someone, with no password, and mails them a
     * link to the page where they choose one. The answer says what
     * became of that email, so the page can. An address that is already
     * a user's is answered as a failed check of the email field.
     */
    public async create(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(CreateUserRequest);
        const user = await Auth.createUser({ email: input.email, firstName: input.firstName, lastName: input.lastName });
        const sentLink = await Passwords.sendFirstPasswordLink(user.id);

        const listedUser: AdminUserRow = {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            isAdmin: user.isAdmin,
            isEmailVerified: user.emailVerifiedAt !== null,
            hasPassword: false,
        };
        const created: CreatedUserJson = {
            user: AdminUserResource.make(listedUser),
            firstPasswordLink: sentLink.outcome,
        };

        return context.response.json(created, HttpStatus.CREATED);
    }

    /**
     * Replaces a user's email address at once, with no code and no
     * password, as only the app's own code can. Each of the three
     * options is one tick box of the admin's form: whether the new
     * address is marked verified, whether the user is signed out
     * everywhere, and whether the address the account had is sent a
     * notice. The framework's defaults are the safe ones: unverified,
     * signed out, and told.
     *
     * The account's own address, and an address another account has,
     * are each answered as a failed check of the email field.
     */
    public async replaceEmail(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ReplaceEmailRequest);
        const user = await Auth.changeEmail(input.userId, input.email, {
            emailVerified: input.emailVerified,
            invalidateSessions: input.invalidateSessions,
            notifyPreviousAddress: input.notifyPreviousAddress,
        });

        return context.response.json(UserResource.make(user));
    }
}

export const AdminUsersController = bindController(AdminUsersControllerDefinition);
