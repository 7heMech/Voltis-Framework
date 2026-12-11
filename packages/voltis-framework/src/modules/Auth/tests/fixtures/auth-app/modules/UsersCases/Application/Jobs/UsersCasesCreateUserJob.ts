import { Job } from "#voltis/modules/Application/Job";
import { AuthManager } from "#voltis/modules/Auth/AuthManager";
import { db } from "#voltis/modules/Database/Helpers/db";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * A job that creates the user its payload names, through the
 * `AuthManager` the container injects, as an application's own job
 * would. `opensHandleFirst` makes it open a `beginTransaction()` handle
 * before the call and roll it back after, so a case sees what the call
 * does beside a handle open in the job's own attempt.
 */
export class UsersCasesCreateUserJob extends Job<{ readonly email: string; readonly opensHandleFirst: boolean }>
{
    public static override readonly displayName: string = "UsersCasesCreateUserJob";

    public constructor(private readonly auth: AuthManager)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        const newUser = TestUsersTable.newUser({ email: this.payload.email, firstName: "Queued" });

        if (this.payload.opensHandleFirst === false)
        {
            await this.auth.createUser(newUser);

            return;
        }

        const handle = await db().beginTransaction();

        try
        {
            await this.auth.createUser(newUser);
        }
        finally
        {
            await handle.rollback();
        }
    }
}
