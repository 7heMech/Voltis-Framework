import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * The column a table of the Auth module's own keeps a user's id in:
 * `user_id`, of the kind the users table's key is.
 */
export class UserIdReferenceColumn
{
    public static readonly displayName: string = "UserIdReferenceColumn";

    public static readonly COLUMN_NAME: string = "user_id";

    /** The column's SQL type, for the install. */
    public static sqlTypeFor(userIdType: UserIdType): string
    {
        return userIdType === UserIdType.Uuid ? "uuid" : "bigint";
    }

    /**
     * A user's id as the statements' types take it. The column object
     * that binds it is the table's own, so a uuid is bound as a uuid.
     */
    public static cellOf(userId: SessionUserId): number
    {
        return userId as number;
    }

    /**
     * A user's id as a statement read it back: a number from a bigint
     * column and text from a uuid one, whichever the declaration's type
     * says.
     */
    public static userIdOf(cell: number): SessionUserId
    {
        return cell as SessionUserId;
    }

    public static declare(userIdType: UserIdType)
    {
        const bigintColumn = bigint(UserIdReferenceColumn.COLUMN_NAME).asNumber();

        if (userIdType === UserIdType.Bigint)
        {
            return bigintColumn;
        }

        // The uuid declaration is given the bigint one's type, so the
        // tables of both kinds share one TypeScript type, as the users
        // table's own key does. The declaration the builder binds and
        // reads values by stays a uuid's.
        return uuid(UserIdReferenceColumn.COLUMN_NAME) as unknown as typeof bigintColumn;
    }
}
