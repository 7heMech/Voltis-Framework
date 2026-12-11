// Composed over `queue-live-app` as `modules/ImpersonationProbe/Domain/AdminRole.ts`.
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * Who the fixture app treats as an admin, for its rule on signing in as
 * another user and for its admin-only route. The live cases about
 * signing in as another user need a rule whose answer a case can change
 * while it lasts, as an app's would when it demotes an admin.
 *
 * The shared users table has no column of the app's own for a role, so
 * an admin is a user whose stored last name is `Admin`. The rule and the
 * route read the user the framework hands them, as it read the row for
 * that request, so a case makes a user an admin, or demotes one, by
 * changing that row.
 */
export class AdminRole
{
    public static readonly displayName: string = "AdminRole";

    /** The last name an admin's row holds. */
    public static readonly LAST_NAME: string = "Admin";

    /** Whether `user`, as the framework read it, is an admin. */
    public static isHeldBy(user: AuthUser): boolean
    {
        return TestUsersTable.rowOf(user).lastName === AdminRole.LAST_NAME;
    }
}
