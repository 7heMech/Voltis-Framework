import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import type { UserColumns } from "@voltis/modules/Auth/Types/UserColumns";
import type { UserColumnsOptions } from "@voltis/modules/Auth/Types/UserColumnsOptions";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { genRandomUuid } from "@voltis/modules/Database/Query/Helpers/genRandomUuid";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";

/**
 * The framework's part of a users table, spread into the app's own
 * column map, `...userColumns()`: `id`, `email`, `passwordHash`,
 * `emailVerifiedAt` and `sessionsInvalidatedStamp`. The app adds its
 * own columns beside them. `userColumns({ id: 'uuid' })` gives the
 * table a uuid key in place of the bigint one.
 *
 * Fresh declarations per call: two tables never share one column
 * object. It reads no config, since a schema file is loaded with no
 * application booted.
 */
export function userColumns<IdType extends UserIdType = "bigint">(options?: UserColumnsOptions<IdType>): UserColumns<IdType>
{
    const columns: UserColumns<UserIdType> = {
        id: options?.id === UserIdType.Uuid ? uuidPrimaryKey() : idPrimaryKey(),
        email: citext().unique(),
        passwordHash: text().nullable(),
        emailVerifiedAt: timestamptz(3).nullable(),
        sessionsInvalidatedStamp: text().default(genRandomUuid()),
    };

    return columns as UserColumns<IdType>;
}
