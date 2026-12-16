import type { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";

/** What `userColumns()` can be told about the columns it declares. */
export type UserColumnsOptions<IdType extends UserIdType = UserIdType> = {
    /** The kind of key the table has. `bigint` when left out. */
    readonly id?: IdType;
};
