import { Resource } from 'voltis/http';
import type { AdminUserJson } from '@modules/Users/Interface/Resources/AdminUserJson';

/** A row of the users table as the admin's list reads it: the columns it shows, and never the password hash. */
export type AdminUserRow = {
    readonly id: number;
    readonly email: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly isAdmin: boolean;
    readonly isEmailVerified: boolean;
    readonly hasPassword: boolean;
};

/** Shapes a user for the admin's list: only the fields named here are sent. */
export class AdminUserResource extends Resource<AdminUserRow>
{
    public static readonly displayName: string = 'AdminUserResource';

    public toJson(user: AdminUserRow): AdminUserJson
    {
        return {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            isEmailVerified: user.isEmailVerified,
            isAdmin: user.isAdmin,
            hasPassword: user.hasPassword,
        };
    }
}
