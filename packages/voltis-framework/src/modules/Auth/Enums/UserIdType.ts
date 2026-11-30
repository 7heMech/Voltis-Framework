/**
 * The two kinds of key a users table can have. `userColumns()` declares
 * the `id` column from it, and it must be the kind `session.userIdType`
 * names, since a session keeps its user's id.
 */
export const UserIdType = {
    /** A `bigint` identity column, read as a number. */
    Bigint: "bigint",

    /** A `uuid` column the database fills with a version 7 UUID. */
    Uuid: "uuid",
} as const;

export type UserIdType = typeof UserIdType[keyof typeof UserIdType];
