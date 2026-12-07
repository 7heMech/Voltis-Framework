import type { AuthUser } from 'voltis/auth';
import { Resource } from 'voltis/http';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';

/**
 * Shapes a user for a response: only the fields named here are sent.
 * A user the framework hands out never holds the password hash, and
 * this sends a yes or no in place of the time the address was verified.
 */
export class UserResource extends Resource<AuthUser>
{
    public static readonly displayName: string = 'UserResource';

    public toJson(user: AuthUser): UserJson
    {
        return {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            isEmailVerified: user.emailVerifiedAt !== null,
            isAdmin: user.isAdmin,
        };
    }
}
