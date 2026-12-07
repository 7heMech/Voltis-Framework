import { Job } from "@voltis/modules/Application/Job";
import { AuthManager } from "@voltis/modules/Auth/AuthManager";

/**
 * A job that deletes each user its payload names, one after another,
 * through the `AuthManager` the container injects, as an application's
 * job that removes accounts unused for a year would. It answers nothing:
 * a case reads what the deletes did.
 */
export class UsersCasesDeleteUsersJob extends Job<{ readonly userIds: readonly number[] }>
{
    public static override readonly displayName: string = "UsersCasesDeleteUsersJob";

    public constructor(private readonly auth: AuthManager)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        for (const userId of this.payload.userIds)
        {
            await this.auth.deleteUser(userId);
        }
    }
}
